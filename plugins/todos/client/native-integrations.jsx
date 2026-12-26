import { claimReminderBatch, OPEN_REMINDERS, readNotificationPermission } from './reminder-batch.mjs';
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { uiError, uiText, useTodosLocale } from './i18n.mjs';
import { createPlannerApi, PLANNER_READ_TIMEOUT_MS } from './planner-api.mjs';
import { plannerRelativeDateLabel } from './planner-present.mjs';
import { deviceZone } from './planner-zone.mjs';
import { taskValue } from '../task-service.mjs';

const POLL_INTERVAL_MS = 30_000;
const BARE_TRIGGER_TASK_CAP = 10;
const MAX_SERIALIZED_BODY_BYTES = 4096;

let selectionClickNonce = 0;

export function parseTaskTriggerQuery(rawQuery) {
  const trimmed = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  if (!trimmed) {
    return { excluded: false, explicitPrefix: false, filter: '' };
  }
  const lower = trimmed.toLowerCase();
  if (
    lower === 'note' ||
    lower === 'notes' ||
    trimmed === '笔记' ||
    lower.startsWith('note:') ||
    lower.startsWith('notes:') ||
    trimmed.startsWith('笔记:') ||
    trimmed.startsWith('笔记：')
  ) {
    return { excluded: true, explicitPrefix: false, filter: '' };
  }
  if (
    lower === 'task' ||
    lower === 'todo' ||
    lower === 'todos' ||
    trimmed === '待办'
  ) {
    return { excluded: false, explicitPrefix: true, filter: '' };
  }
  const prefixMatch = trimmed.match(/^(?:task|todos?|待办)[:：]\s*(.*)$/i);
  if (prefixMatch) {
    return { excluded: false, explicitPrefix: true, filter: prefixMatch[1].trim() };
  }
  return { excluded: false, explicitPrefix: false, filter: trimmed };
}

function truncateUtf8(str, maxBytes) {
  if (!str) return '';
  if (typeof TextEncoder === 'undefined') {
    return str.length > maxBytes ? `${str.slice(0, maxBytes)}…` : str;
  }
  const encoder = new TextEncoder();
  if (encoder.encode(str).byteLength <= maxBytes) return str;
  let out = '';
  let used = 0;
  for (const ch of str) {
    const size = encoder.encode(ch).byteLength;
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return `${out}…`;
}

function requestBrowserNotificationPermission() {
  if (typeof window === 'undefined' || typeof window.Notification === 'undefined') {
    return Promise.resolve('unsupported');
  }
  const api = window.Notification;
  if (typeof api.requestPermission !== 'function') {
    return Promise.resolve(readNotificationPermission());
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(typeof value === 'string' && value ? value : readNotificationPermission());
    };
    try {
      const maybePromise = api.requestPermission(finish);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(finish, () => finish(readNotificationPermission()));
      }
    } catch {
      finish(readNotificationPermission());
    }
  });
}

function priorityLabel(priority) {
  if (priority === 'urgent') return uiText('紧急');
  if (priority === 'high') return uiText('高');
  return uiText('普通');
}

function formatDueText(task, language, zone) {
  if (!task?.startAt) return '';
  return plannerRelativeDateLabel(task.startAt, language, zone);
}

function splitSelectionToTask(raw) {
  const trimmed = raw.trim();
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const firstLine = lines[0] || trimmed;
  const title = [...firstLine].slice(0, 120).join('').trim();
  const isMultiline = lines.length > 1 || /\r?\n/.test(trimmed);
  const body = isMultiline || [...trimmed].length > 120 ? [...trimmed].slice(0, 20000).join('') : '';
  return { title, body };
}

function selectionRequestId(title, body, nonce = `${Date.now().toString(36)}-${++selectionClickNonce}`) {
  const input = `${title}\n${body}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((ch + i) & 0xffff), 0x01000193) >>> 0;
  }
  return `sel-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}-${input.length}-${nonce}`;
}

export function createTodosRootController(ctx, probe) {
  let disposed = false;
  let apiIdentity = null;
  let apiCall = null;
  let polling = null;
  let claiming = null;
  let pendingOpenTask = null;
  let syncGen = 0;
  let pollAgain = false;

  let layoutService = null;
  let contextMenusService = null;

  const listeners = new Set();
  const externalMutationListeners = new Set();
  const openTaskListeners = new Set();
  const taskTitleCache = new Map();

  const initialProbe = probe.snapshot();
  let lastPolledIdentity = null;

  let state = {
    identity: initialProbe.value ?? null,
    probeError: initialProbe.error || '',
    lastError: '',
    summary: null,
    todayTasks: [],
    overdueCount: 0,
  };

  function emit() {
    for (const listener of listeners) listener();
  }

  function setState(patch) {
    state = { ...state, ...patch };
    emit();
  }

  function getApi(identity) {
    if (!identity) return null;
    if (apiIdentity !== identity || !apiCall) {
      apiIdentity = identity;
      apiCall = createPlannerApi(identity);
    }
    return apiCall;
  }

  async function ensureApi() {
    let identity = probe.snapshot().value;
    if (!identity) {
      await probe.refresh();
      identity = probe.snapshot().value;
    }
    if (!identity) throw new Error(probe.snapshot().error || uiText('任务不可用'));
    return getApi(identity);
  }

  function openPanel() {
    const layout = layoutService ?? ctx.get?.('layout');
    try {
      layout?.selectPanel?.('corilo-todos');
    } catch {}
  }

  function dispatchOpenTask(taskOrId) {
    pendingOpenTask = taskOrId;
    openPanel();
    for (const listener of openTaskListeners) listener(taskOrId);
  }

  async function openTask(taskId) {
    if (!taskId) {
      openPanel();
      return;
    }
    const call = await ensureApi();
    const task = await call('tasks/read', { id: taskId }, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS));
    if (task?.title) taskTitleCache.set(task.id, task.title);
    dispatchOpenTask(task);
  }

  function notifyToast(text, success = true, action) {
    const menus = contextMenusService ?? ctx.get?.('contextMenus');
    menus?.notify?.(text, success, action);
  }

  async function claimReminders(call) {
    if (disposed || claiming) return claiming ?? false;
    claiming = claimReminderBatch(call, {
      active: () => !disposed,
      remember: ({ id, title }) => {
        if (id && title) taskTitleCache.set(id, title);
      },
      open: async (target) => {
        if (target === OPEN_REMINDERS) dispatchOpenTask(target);
        else await openTask(target);
      },
      toast: (title, run) => notifyToast(title, true, {
        label: uiText('查看'),
        failureLabel: uiText('打开失败'),
        run,
      }),
    }).finally(() => {
      claiming = null;
    });
    return claiming;
  }

  function todayState(todayTasks) {
    let overdueCount = 0;
    for (const task of todayTasks) {
      if (task.classification?.overdue) overdueCount++;
      if (task.id && task.title) taskTitleCache.set(task.id, task.title);
    }
    return { todayTasks, overdueCount };
  }

  async function poll({ claim = true } = {}) {
    if (disposed) return;
    const snap = probe.snapshot();
    const identity = snap.value ?? null;
    if (!identity) {
      const nextProbeError = snap.error || '';
      if (state.identity !== null || state.probeError !== nextProbeError) {
        setState({ identity: null, probeError: nextProbeError });
      }
      return;
    }
    if (polling) return polling;
    const gen = ++syncGen;
    lastPolledIdentity = identity;
    const call = getApi(identity);
    polling = (async () => {
      try {
        const timeZone = deviceZone();
        const signal = AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS);
        const claimedAny = claim ? await claimReminders(call) : false;
        if (disposed) return;
        const summary = await call('tasks/summary', { timeZone }, signal);
        if (disposed || gen !== syncGen) {
          if (claimedAny && !disposed) {
            for (const listener of externalMutationListeners) listener();
          }
          return;
        }

        let todayTasks = [];
        if (summary?.views?.today > 0) {
          const res = await call('tasks/list', { view: 'today', timeZone }, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS));
          if (disposed || gen !== syncGen) {
            if (claimedAny && !disposed) {
              for (const listener of externalMutationListeners) listener();
            }
            return;
          }
          todayTasks = res?.items ?? [];
        }
        setState({ identity, probeError: '', lastError: '', summary, ...todayState(todayTasks) });

        if (claimedAny) {
          for (const listener of externalMutationListeners) listener();
        }
      } catch (error) {
        if (!disposed && gen === syncGen) {
          setState({
            lastError: error?.message || '任务连接失败，请刷新',
          });
        }
      }
    })().finally(() => {
      polling = null;
      if (!disposed && pollAgain) {
        pollAgain = false;
        void poll({ claim: false });
      }
    });
    return polling;
  }

  function syncFromPlanner({ summary, todayItems, mutated = false } = {}) {
    if (disposed || !summary) return;
    const gen = ++syncGen;
    const snap = probe.snapshot();
    const identity = snap.value ?? state.identity;
    const count = summary.views?.today ?? 0;
    const patch = { identity, probeError: '', lastError: '', summary };
    if (Array.isArray(todayItems) || count === 0) {
      setState({ ...patch, ...todayState(todayItems ?? []) });
      return;
    }

    const needTodayFetch = mutated || state.summary?.views?.today !== count || !state.todayTasks.length;
    setState(patch);
    if (!needTodayFetch || !identity) return;
    if (polling) {
      pollAgain = true;
      return;
    }
    const call = getApi(identity);
    void call('tasks/list', { view: 'today', timeZone: deviceZone() }, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS))
      .catch(() => null)
      .then(res => {
        if (!res || disposed || gen !== syncGen || state.identity !== identity) return;
        setState(todayState(res.items ?? []));
      });
  }

  function notifyExternalMutation() {
    for (const listener of externalMutationListeners) listener();
    void poll({ claim: false });
  }

  function notifyPlannerMutation() {
    void poll({ claim: false });
  }

  // Subscribe to optional layout & contextMenus services dynamically.
  ctx.inject(['layout'], (scope) => {
    scope.effect(() => {
      layoutService = scope.layout;
      return () => {
        if (layoutService === scope.layout) layoutService = null;
      };
    });
  });

  ctx.inject(['contextMenus'], (scope) => {
    scope.effect(() => {
      contextMenusService = scope.contextMenus;
      return () => {
        if (contextMenusService === scope.contextMenus) contextMenusService = null;
      };
    });
  });

  // React to /todo host slash command execution in real time.
  const offCommandExecuted = ctx.on?.('command/executed', (_sessionId, name, result) => {
    if (name === 'todo' && result?.kind === 'success') {
      notifyExternalMutation();
      notifyToast(uiText('已添加到待办'), true, {
        label: uiText('打开待办'),
        failureLabel: uiText('打开失败'),
        run: () => openPanel(),
      });
    }
  });

  const unsubProbe = probe.subscribe(() => {
    const snap = probe.snapshot();
    const id = snap.value ?? null;
    const probeError = snap.error || '';
    if (id !== state.identity || probeError !== state.probeError) {
      setState({ identity: id, probeError });
    }
    if (id && id !== lastPolledIdentity) {
      void poll({ claim: true });
    }
  });

  if (probe.snapshot().value) {
    void poll({ claim: true });
  }

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void poll({ claim: true });
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const timer = setInterval(() => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      void poll({ claim: true });
    }
  }, POLL_INTERVAL_MS);

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ensureApi,
    poll,
    refresh: async () => {
      await probe.refresh();
      return poll({ claim: false });
    },
    claimNow: () => poll({ claim: true }),
    syncFromPlanner,
    openPanel,
    get openSettings() {
      const navigation = ctx.get?.('settingsNavigation');
      return navigation && (() => navigation.open({ section: 'corilo-todos' }));
    },
    openTask,
    notifyToast,
    notifyExternalMutation,
    notifyPlannerMutation,
    taskTitleCache,
    subscribeExternalMutation: (listener) => {
      externalMutationListeners.add(listener);
      return () => externalMutationListeners.delete(listener);
    },
    subscribeOpenTask: (listener) => {
      openTaskListeners.add(listener);
      return () => openTaskListeners.delete(listener);
    },
    consumePendingOpenTask: () => {
      const next = pendingOpenTask;
      pendingOpenTask = null;
      return next;
    },
    dispose() {
      disposed = true;
      pollAgain = false;
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      unsubProbe();
      if (typeof offCommandExecuted === 'function') offCommandExecuted();
      listeners.clear();
      externalMutationListeners.clear();
      openTaskListeners.clear();
    },
  };
}

function TaskTriggerIcon({ size = 16, className }) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="m8 12 3 3 5-6" />
    </svg>
  );
}

function AddSelectionToTodosAction({ readText, clearSelection, dismiss, controller }) {
  useTodosLocale();
  return (
    <button
      type="button"
      className="corilo-todos-selection-action"
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => {
        const raw = readText();
        if (!raw || !raw.trim()) {
          dismiss();
          return;
        }
        const { title, body } = splitSelectionToTask(raw);
        if (!title) {
          dismiss();
          return;
        }
        clearSelection();
        dismiss();
        const requestId = selectionRequestId(title, body);
        void (async () => {
          try {
            const call = await controller.ensureApi();
            const task = await call('tasks/create', {
              value: { title, body },
              requestId,
            });
            controller.notifyExternalMutation();
            controller.notifyToast(uiText('已加入收集箱：{title}', { title: task.title }), true, {
              label: uiText('查看'),
              failureLabel: uiText('打开失败'),
              run: () => controller.openTask(task.id),
            });
          } catch (error) {
            controller.notifyToast(uiError(error?.message, '添加待办失败'), false);
          }
        })();
      }}
    >
      {uiText('加入待办')}
    </button>
  );
}

export function registerNativeIntegrations(ctx, controller) {
  // Bare /todo command decoration -> popupSelect of today/overdue tasks + Open Todos.
  ctx.inject(['commandUi'], (scope) => {
    scope.effect(() =>
      scope.commandUi.decorate({
        name: 'todo',
        available: () => true,
        ui: {
          kind: 'popupSelect',
          searchLabels: () => ({
            placeholder: uiText('搜索今日或逾期任务…'),
            empty: uiText('今日暂无待办'),
            noResults: uiText('没有找到匹配的任务'),
          }),
          async options(_session, signal) {
            const zone = deviceZone();
            const language = ctx.locale?.getSnapshot?.()?.active ?? 'zh';
            let items = [];
            try {
              const call = await controller.ensureApi();
              const res = await call('tasks/list', { view: 'today', timeZone: zone }, signal);
              items = res?.items ?? [];
            } catch {
              if (signal?.aborted) throw signal.reason;
              items = controller.getSnapshot().todayTasks ?? [];
            }
            const overdueGroup = { name: 'overdue', label: uiText('逾期截止') };
            const todayGroup = { name: 'today', label: uiText('今日安排') };
            const actionGroup = { name: 'actions', label: uiText('快捷操作') };
            const opts = items.map((task) => {
              const parts = [];
              const due = formatDueText(task, language, zone);
              if (due) parts.push(due);
              if (task.listName) parts.push(task.listName);
              return {
                id: `task:${task.id}`,
                label: task.title,
                detail: parts.length ? parts.join(' · ') : undefined,
                badge:
                  task.priority === 'urgent'
                    ? uiText('紧急')
                    : task.priority === 'high'
                      ? uiText('高')
                      : undefined,
                group: task.classification?.overdue ? overdueGroup : todayGroup,
              };
            });
            opts.push({
              id: 'action:open-todos',
              label: uiText('打开待办面板'),
              detail: uiText('查看全部任务与日历'),
              group: actionGroup,
            });
            return opts;
          },
          async onSelect(option) {
            if (option.id === 'action:open-todos') {
              controller.openPanel();
              return;
            }
            if (option.id.startsWith('task:')) {
              await controller.openTask(option.id.slice(5));
            }
          },
        },
      }),
    );
  });

  // @task input trigger source with required ReferenceCodec and openReference.
  ctx.inject(['inputTriggers'], (scope) => {
    scope.effect(() =>
      scope.inputTriggers.registerSource({
        trigger: '@',
        name: 'corilo-task',
        order: 25,
        showGroupTitle: false,
        async candidates(_session, { query, signal }) {
          try {
            const parsed = parseTaskTriggerQuery(query);
            if (parsed.excluded) return [];
            const call = await controller.ensureApi();
            const zone = deviceZone();
            const language = ctx.locale?.getSnapshot?.()?.active ?? 'zh';
            const section = uiText('待办');
            const res = await call(
              'tasks/list',
              { view: 'all', query: parsed.filter, timeZone: zone },
              signal,
            );
            if (signal?.aborted) return [];
            const rawItems = res?.items ?? [];
            const isBare = !parsed.explicitPrefix && !parsed.filter;
            const rankTask = (task) => {
              if (task?.classification?.overdue) return 0;
              if (task?.classification?.group === '今日安排') return 1;
              return 2;
            };
            const ordered =
              isBare || !parsed.filter
                ? [...rawItems].sort((a, b) => rankTask(a) - rankTask(b))
                : rawItems;
            const limit = isBare ? BARE_TRIGGER_TASK_CAP : 30;
            return ordered.slice(0, limit).map((task) => {
              controller.taskTitleCache.set(task.id, task.title);
              const parts = [];
              const due = formatDueText(task, language, zone);
              if (due) parts.push(due);
              if (task.listName) parts.push(task.listName);
              if (task.priority && task.priority !== 'normal') {
                parts.push(priorityLabel(task.priority));
              }
              return {
                name: task.title,
                description: parts.length ? parts.join(' · ') : uiText('收集箱'),
                icon: TaskTriggerIcon,
                section,
                value: task.id,
              };
            });
          } catch {
            return [];
          }
        },
        onPick({ candidate }) {
          const id = candidate.value ?? candidate.name;
          const label = candidate.label ?? candidate.name;
          controller.taskTitleCache.set(id, label);
          return {
            insert: {
              source: 'corilo-task',
              ref: id,
              label,
              appearance: 'file',
              clipboardText: `@task:${label}`,
            },
          };
        },
        codec: {
          clipboardText(ref) {
            const title = controller.taskTitleCache.get(ref);
            return title ? `@task:${title}` : uiText('待办');
          },
          async serialize(ref, signal) {
            const call = await controller.ensureApi();
            const task = await call('tasks/read', { id: ref }, signal);
            if (task?.title) controller.taskTitleCache.set(ref, task.title);
            const parts = [
              `Task: ${task.title}`,
              `status: ${task.status}`,
              `priority: ${task.priority}`,
              `startAt: ${task.startAt ?? 'none'}`,
            ];
            if (task.endAt) parts.push(`endAt: ${task.endAt}`);
            if (task.listName) parts.push(`listName: ${task.listName}`);
            if (task.reminderAt) parts.push(`reminderAt: ${task.reminderAt}`);
            const header = `[${parts.join(' | ')}]`;
            const body = typeof task.body === 'string' ? task.body.trim() : '';
            if (!body) return header;
            return `${header}\n${truncateUtf8(body, MAX_SERIALIZED_BODY_BYTES)}`;
          },
        },
        openReference(_session, { ref }) {
          void controller.openTask(ref).catch((error) => {
            controller.notifyToast(uiError(error?.message, '打开失败'), false);
          });
          return true;
        },
      }),
    );
  });

  ctx.slots.inject('conversation.input.reference.icon', () =>
    ctx.slots.register(
      { name: 'conversation.input.reference.icon', key: 'corilo-task' },
      TaskTriggerIcon,
    ),
  );

  // Chat text selection action: "Add to Todos".
  ctx.slots.inject('conversation.chat.selection-actions', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.selection-actions',
        id: 'corilo-todos-add',
        order: 30,
        inject: () => ({ controller }),
      },
      AddSelectionToTodosAction,
    ),
  );

  // Action Card UI for corilo_propose_todos.
  function BoundProposeTodosCard(props) {
    return <ProposeTodosCard {...props} controller={controller} />;
  }
  ctx.inject(['actionCards'], (scope) => {
    scope.effect(() =>
      scope.actionCards.register({
        action: 'corilo_propose_todos',
        locale: 'corilo-todos',
        Body: BoundProposeTodosCard,
      }),
    );
  });

  // Native DSH Settings section & icon (guarded so minimal tests without settings shell never fail).
  ctx.effect(() => {
    if (!ctx.slots?.inject) return;
    const disposeSection = ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: 'corilo-todos',
          order: 61,
          label: () => uiText('待办'),
          inject: () => ({ controller }),
        },
        TodosNativeSettingsSection,
      ),
    );
    const disposeIcon = ctx.slots.inject('settings.section.icon', () =>
      ctx.slots.register(
        {
          name: 'settings.section.icon',
          id: 'corilo-todos',
        },
        TodosSettingsSectionIcon,
      ),
    );
    return () => {
      disposeSection?.();
      disposeIcon?.();
    };
  });
}

function TodosSettingsSectionIcon({ size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="m8 12 3 3 5-6" />
    </svg>
  );
}

export function TodosNativeSettingsSection({ close, controller }) {
  useTodosLocale();
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [permission, setPermission] = useState(readNotificationPermission);
  const [requestingPerm, setRequestingPerm] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [upcomingCount, setUpcomingCount] = useState(null);

  useEffect(() => {
    setPermission(readNotificationPermission());
    const ac = new AbortController();
    const timeoutId = setTimeout(() => ac.abort(), PLANNER_READ_TIMEOUT_MS);

    void (async () => {
      try {
        await controller.refresh?.();
        if (ac.signal.aborted) return;
        const call = await controller.ensureApi();
        if (ac.signal.aborted) return;
        const res = await call('reminders/upcoming', {}, ac.signal);
        if (ac.signal.aborted) return;
        setUpcomingCount(Array.isArray(res?.items) ? res.items.length : 0);
      } catch {
        // Ignore abort or offline errors; status banner already reflects controller state.
      } finally {
        clearTimeout(timeoutId);
      }
    })();

    return () => {
      clearTimeout(timeoutId);
      ac.abort();
    };
  }, [controller]);

  const errorText = snap.probeError || snap.lastError || '';
  const connected = Boolean(snap.identity) && !errorText;
  const offline = Boolean(errorText);
  const hasStats = Boolean(snap.identity && snap.summary);

  const stats = [
    {
      key: 'inbox',
      label: uiText('收集箱'),
      value: hasStats ? snap.summary.views?.inbox ?? 0 : '—',
      alert: false,
    },
    {
      key: 'today',
      label: uiText('今天'),
      value: hasStats ? snap.summary.views?.today ?? 0 : '—',
      alert: false,
    },
    {
      key: 'overdue',
      label: uiText('逾期截止'),
      value: hasStats ? snap.overdueCount : '—',
      alert: hasStats && snap.overdueCount > 0,
    },
    {
      key: 'unread',
      label: uiText('未读提醒'),
      value: hasStats ? snap.summary.unreadReminders ?? 0 : '—',
      alert: hasStats && snap.summary.unreadReminders > 0,
    },
    {
      key: 'upcoming',
      label: uiText('即将到来'),
      value: hasStats && upcomingCount !== null ? upcomingCount : '—',
      alert: false,
    },
  ];

  const permissionStatus =
    permission === 'granted'
      ? { label: uiText('已允许'), tone: 'is-ok' }
      : permission === 'denied'
        ? { label: uiText('已拒绝'), tone: 'is-error' }
        : permission === 'default'
          ? { label: uiText('未设置'), tone: '' }
          : { label: uiText('不支持'), tone: '' };

  async function handleRequestPermission() {
    if (requestingPerm || permission !== 'default') return;
    if (typeof window === 'undefined' || typeof window.Notification === 'undefined') {
      setPermission('unsupported');
      return;
    }
    setRequestingPerm(true);
    try {
      const next = await requestBrowserNotificationPermission();
      setPermission(next);
      controller.notifyToast(
        uiText(next === 'granted' ? '网页通知已允许' : '未允许网页通知'),
        next === 'granted',
      );
      if (next === 'granted') void controller.claimNow?.();
    } catch {
      setPermission(readNotificationPermission());
    } finally {
      setRequestingPerm(false);
    }
  }

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    try {
      const call = await controller.ensureApi();
      const value = await call('export', {}, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS));
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = 'corilo-todos-export.json';
      a.click();
      setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }, 1000);
      controller.notifyToast(uiText('已导出数据'), true);
    } catch (error) {
      controller.notifyToast(uiError(error?.message, '导出失败'), false);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="corilo-todos corilo-todos-settings">
      <h2 className="corilo-todos-settings-title">{uiText('待办')}</h2>

      <section className="corilo-todos-settings-group" aria-label={uiText('存储状态')}>
        <h3 className="corilo-todos-settings-group-title">{uiText('存储状态')}</h3>
        <div className="corilo-todos-settings-card">
          <div className="corilo-todos-settings-row">
            <div className="corilo-todos-settings-row-copy">
              <div className="corilo-todos-settings-row-title">{uiText('待办数据')}</div>
              <p className={`corilo-todos-settings-row-desc${offline ? ' is-error' : ''}`}>
                {offline
                  ? uiError(errorText, '任务连接失败，请刷新')
                  : connected
                    ? uiText('任务和提醒保存在本机。')
                    : uiText('正在连接任务服务…')}
              </p>
            </div>
            <div className="corilo-todos-settings-row-controls">
              <span
                className={`corilo-todos-settings-pill${
                  connected ? ' is-ok' : offline ? ' is-error' : ''
                }`}
              >
                <span className="corilo-todos-settings-pill-dot" aria-hidden="true" />
                {uiText(connected ? '已连接' : offline ? '离线' : '连接中')}
              </span>
            </div>
          </div>
          <div className="corilo-todos-settings-stats">
            {stats.map((item) => (
              <div key={item.key} className="corilo-todos-settings-stat">
                <span
                  className={`corilo-todos-settings-stat-value${item.alert ? ' is-alert' : ''}`}
                >
                  {item.value}
                </span>
                <span className="corilo-todos-settings-stat-label">{item.label}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="corilo-todos-settings-group" aria-label={uiText('浏览器提醒通知')}>
        <h3 className="corilo-todos-settings-group-title">{uiText('浏览器提醒通知')}</h3>
        <div className="corilo-todos-settings-card">
          <div className="corilo-todos-settings-row">
            <div className="corilo-todos-settings-row-copy">
              <div className="corilo-todos-settings-row-title">{uiText('网页提醒权限')}</div>
              <p className="corilo-todos-settings-row-desc">
                {uiText(
                  '允许浏览器通知并保持页面打开，即可收到提醒。离线期间的提醒会在下次打开时汇总显示。',
                )}
              </p>
              {permission === 'denied' && (
                <p className="corilo-todos-settings-row-desc">
                  {uiText('如需启用，请在浏览器站点设置中允许通知权限。')}
                </p>
              )}
            </div>
            <div className="corilo-todos-settings-row-controls">
              <span
                className={`corilo-todos-settings-pill${
                  permissionStatus.tone ? ` ${permissionStatus.tone}` : ''
                }`}
              >
                <span className="corilo-todos-settings-pill-dot" aria-hidden="true" />
                {permissionStatus.label}
              </span>
              {permission === 'default' && (
                <button
                  type="button"
                  className="corilo-todos-settings-btn corilo-todos-settings-btn-primary"
                  disabled={requestingPerm}
                  onClick={() => {
                    void handleRequestPermission();
                  }}
                >
                  {uiText('允许网页通知')}
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="corilo-todos-settings-group" aria-label={uiText('快捷操作')}>
        <h3 className="corilo-todos-settings-group-title">{uiText('快捷操作')}</h3>
        <div className="corilo-todos-settings-card">
          <div className="corilo-todos-settings-row">
            <div className="corilo-todos-settings-row-copy">
              <div className="corilo-todos-settings-row-title">{uiText('待办面板')}</div>
              <p className="corilo-todos-settings-row-desc">{uiText('查看全部任务与日历')}</p>
            </div>
            <div className="corilo-todos-settings-row-controls">
              <button
                type="button"
                className="corilo-todos-settings-btn"
                onClick={() => {
                  close?.();
                  controller.openPanel();
                }}
              >
                {uiText('打开待办')}
              </button>
            </div>
          </div>
          <div className="corilo-todos-settings-row">
            <div className="corilo-todos-settings-row-copy">
              <div className="corilo-todos-settings-row-title">{uiText('JSON 数据备份')}</div>
              <p className="corilo-todos-settings-row-desc">
                {uiText('下载全部任务、清单与提醒记录（corilo-todos-export.json）')}
              </p>
            </div>
            <div className="corilo-todos-settings-row-controls">
              <button
                type="button"
                className="corilo-todos-settings-btn"
                disabled={exporting || (!snap.identity && offline)}
                onClick={() => {
                  void handleExport();
                }}
              >
                {uiText(exporting ? '导出中…' : '导出 JSON 备份')}
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

const PROPOSED_TODO_ALLOWED_KEYS = new Set([
  'title',
  'body',
  'priority',
  'startAt',
  'endAt',
  'allDay',
  'reminderAt',
]);
const PROPOSED_TODO_PRIORITIES = new Set(['normal', 'high', 'urgent']);

export function parseProposedTodoItems(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
  if (Object.keys(details).some((key) => key !== 'items')) return null;
  const rawItems = details.items;
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 20) return null;
  const parsed = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    if (Object.keys(item).some((key) => !PROPOSED_TODO_ALLOWED_KEYS.has(key))) return null;
    if (typeof item.title !== 'string') return null;
    const title = item.title.trim();
    if (!title || [...title].length > 200) return null;
    if (item.body !== undefined && (typeof item.body !== 'string' || [...item.body].length > 4000)) {
      return null;
    }
    if (item.priority !== undefined && !PROPOSED_TODO_PRIORITIES.has(item.priority)) return null;
    if (item.allDay !== undefined && typeof item.allDay !== 'boolean') return null;
    for (const field of ['startAt', 'endAt', 'reminderAt']) {
      if (item[field] !== undefined && item[field] !== null && typeof item[field] !== 'string') {
        return null;
      }
    }
    const candidate = {
      title,
      body: item.body ?? '',
      priority: item.priority ?? 'normal',
      startAt: item.startAt ?? null,
      endAt: item.endAt ?? null,
      allDay: item.allDay ?? true,
      reminderAt: item.reminderAt ?? null,
    };
    let validated;
    try {
      validated = taskValue(candidate);
    } catch {
      return null;
    }
    parsed.push({
      title: validated.title,
      body: validated.body,
      priority: validated.priority,
      startAt: validated.startAt,
      endAt: validated.endAt,
      allDay: validated.allDay,
      reminderAt: validated.reminderAt,
    });
  }
  return parsed;
}

function formatProposedItemDate(item, language, zone) {
  if (!item?.startAt) return '';
  if (item.allDay && /^\d{4}-\d{2}-\d{2}$/.test(item.startAt)) {
    return plannerRelativeDateLabel(item.startAt, language, zone);
  }
  return plannerRelativeDateLabel(item.startAt, language, zone);
}

function actionCardRefusalMessage(reason, tr) {
  if (reason === 'no_items_selected') return tr('请至少选择一项待办');
  if (reason === 'read-only') return tr('当前会话为只读模式，无法创建待办');
  return tr('当前无法执行该操作');
}

function ProposeTodosCardBody({ proposal, decision, summary, act, t, controller, items }) {
  const language = useTodosLocale();
  const tr = (key, params) => (typeof t === 'function' ? t(key, params) : uiText(key, params));
  const [selected, setSelected] = useState(() => new Set(items.map((_, index) => index)));
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const phase = decision?.phase;
  const isOffer = !decision || phase === 'failed';
  const isCreated = phase === 'created';
  const isDismissed = phase === 'dismissed';

  const selectedIndices = items
    .map((_, index) => index)
    .filter((index) => selected.has(index));
  const allSelected = selectedIndices.length === items.length;
  const zone = deviceZone();

  function toggleIndex(index) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
    if (errorMsg) setErrorMsg('');
  }

  function toggleAll() {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(items.map((_, index) => index)));
    }
    if (errorMsg) setErrorMsg('');
  }

  async function handleCreate() {
    if (busy || selectedIndices.length === 0) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const result = await act('create', { indices: selectedIndices });
      if (!result) {
        setErrorMsg(tr('操作失败'));
        return;
      }
      if (result.status === 'settled' && result.decision?.phase === 'created') {
        controller.notifyExternalMutation();
        const createdCount = Number(result.decision.data?.createdCount) || selectedIndices.length;
        const failedCount = Number.isInteger(result.decision.data?.failedCount)
          ? result.decision.data.failedCount
          : 0;
        const toastText =
          failedCount > 0
            ? tr('已添加 {created} 项待办，{failed} 项失败', {
                created: createdCount,
                failed: failedCount,
              })
            : tr('已添加 {count} 项待办', { count: createdCount });
        controller.notifyToast(toastText, failedCount === 0, {
          label: tr('打开待办'),
          failureLabel: tr('打开失败'),
          run: () => controller.openPanel(),
        });
      } else if (result.status === 'settled' && result.decision?.phase === 'failed') {
        const hostError = result.decision.data?.error;
        setErrorMsg(uiError(hostError, '添加待办失败', tr));
      } else if (result.status === 'refused') {
        setErrorMsg(actionCardRefusalMessage(result.reason, tr));
      } else if (result.status === 'unconfirmed') {
        setErrorMsg(tr('操作结果未确认，请检查待办列表'));
      }
    } catch (error) {
      setErrorMsg(uiError(error?.message, '添加待办失败', tr));
    } finally {
      setBusy(false);
    }
  }

  async function handleDismiss() {
    if (busy) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const result = await act('dismiss');
      if (!result) {
        setErrorMsg(tr('操作失败'));
      } else if (result.status === 'refused') {
        setErrorMsg(actionCardRefusalMessage(result.reason, tr));
      } else if (result.status === 'unconfirmed') {
        setErrorMsg(tr('操作结果未确认，请检查待办列表'));
      }
    } catch (error) {
      setErrorMsg(uiError(error?.message, '操作失败', tr));
    } finally {
      setBusy(false);
    }
  }

  if (isCreated) {
    const createdTitles = Array.isArray(decision?.data?.titles)
      ? decision.data.titles.filter((title) => typeof title === 'string' && title.trim())
      : [];
    const createdCount =
      Number.isInteger(decision?.data?.createdCount)
        ? decision.data.createdCount
        : createdTitles.length;
    const skippedCount =
      Number.isInteger(decision?.data?.skippedCount) ? decision.data.skippedCount : 0;
    const failedCount =
      Number.isInteger(decision?.data?.failedCount) ? decision.data.failedCount : 0;
    const partialErrors = Array.isArray(decision?.data?.errors)
      ? decision.data.errors.filter((msg) => typeof msg === 'string' && msg.trim())
      : [];

    return (
      <div className="corilo-todos corilo-todos-ac">
        {summary}
        <div className="corilo-todos-ac-settled" role="status">
          <div className="corilo-todos-ac-settled-head">
            <span className="corilo-todos-ac-settled-badge" aria-hidden="true">✓</span>
            <span>{tr('已添加 {count} 项待办', { count: createdCount })}</span>
            {skippedCount > 0 && (
              <span className="corilo-todos-ac-settled-skipped">
                · {tr('已跳过 {count} 项', { count: skippedCount })}
              </span>
            )}
          </div>
          {createdTitles.length > 0 && (
            <ul className="corilo-todos-ac-settled-list">
              {createdTitles.map((title, idx) => (
                <li key={`${idx}-${title}`} className="corilo-todos-ac-settled-item">
                  {title}
                </li>
              ))}
            </ul>
          )}
          {failedCount > 0 && (
            <p role="alert" className="corilo-todos-ac-warning">
              {partialErrors.length > 0
                ? tr('有 {count} 项添加失败：{reason}', {
                    count: failedCount,
                    reason: uiError(partialErrors[0], '操作失败', tr),
                  })
                : tr('有 {count} 项添加失败', { count: failedCount })}
            </p>
          )}
        </div>
        <footer className="corilo-todos-ac-footer">
          <button
            type="button"
            className="corilo-todos-ac-btn corilo-todos-ac-btn-secondary"
            onClick={() => controller.openPanel()}
          >
            {tr('打开待办')}
          </button>
        </footer>
      </div>
    );
  }

  if (isDismissed) {
    return (
      <div className="corilo-todos corilo-todos-ac">
        {summary}
        <p role="status" className="corilo-todos-ac-status">
          {tr('已忽略本次待办建议')}
        </p>
      </div>
    );
  }

  if (!isOffer) {
    return (
      <div className="corilo-todos corilo-todos-ac">
        {summary}
      </div>
    );
  }

  const hostFailure = phase === 'failed' ? uiError(decision?.data?.error, '添加待办失败', tr) : '';
  const alertText = errorMsg || hostFailure;

  return (
    <div className="corilo-todos corilo-todos-ac" data-card-id={proposal.cardId}>
      {summary}
      <div className="corilo-todos-ac-toolbar">
        <span className="corilo-todos-ac-count">
          {tr('已选 {selected} / {total} 项', {
            selected: selectedIndices.length,
            total: items.length,
          })}
        </span>
        {items.length > 1 && (
          <button
            type="button"
            className="corilo-todos-ac-link"
            disabled={busy}
            onClick={toggleAll}
          >
            {allSelected ? tr('取消全选') : tr('全选')}
          </button>
        )}
      </div>
      <ul className="corilo-todos-ac-list">
        {items.map((item, index) => {
          const isChecked = selected.has(index);
          const dateBadge = formatProposedItemDate(item, language, zone);
          const reminderBadge = item.reminderAt
            ? plannerRelativeDateLabel(item.reminderAt, language, zone)
            : '';
          return (
            <li
              key={index}
              className={`corilo-todos-ac-row${isChecked ? '' : ' is-unchecked'}`}
            >
              <label className="corilo-todos-ac-item">
                <input
                  type="checkbox"
                  className="corilo-todos-ac-checkbox"
                  checked={isChecked}
                  disabled={busy}
                  onChange={() => toggleIndex(index)}
                />
                <span className="corilo-todos-ac-item-main">
                  <span className="corilo-todos-ac-item-head">
                    <span className="corilo-todos-ac-item-title">{item.title}</span>
                    {item.priority !== 'normal' && (
                      <span
                        className={`corilo-todos-ac-badge corilo-todos-ac-badge-${item.priority}`}
                      >
                        {tr(item.priority === 'urgent' ? '紧急' : '高')}
                      </span>
                    )}
                    {dateBadge && (
                      <span className="corilo-todos-ac-badge">{dateBadge}</span>
                    )}
                    {reminderBadge && (
                      <span className="corilo-todos-ac-badge">
                        {tr('提醒')} · {reminderBadge}
                      </span>
                    )}
                  </span>
                  {item.body && item.body.trim() ? (
                    <span className="corilo-todos-ac-item-body">{item.body.trim()}</span>
                  ) : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {alertText ? (
        <p role="alert" className="corilo-todos-ac-error">
          {alertText}
        </p>
      ) : null}
      <footer className="corilo-todos-ac-footer">
        <button
          type="button"
          className="corilo-todos-ac-btn corilo-todos-ac-btn-ghost"
          disabled={busy}
          onClick={() => {
            void handleDismiss();
          }}
        >
          {tr('忽略')}
        </button>
        <button
          type="button"
          className="corilo-todos-ac-btn corilo-todos-ac-btn-primary"
          disabled={busy || selectedIndices.length === 0}
          onClick={() => {
            void handleCreate();
          }}
        >
          {busy
            ? tr('正在添加…')
            : tr('加入待办 ({count})', { count: selectedIndices.length })}
        </button>
      </footer>
    </div>
  );
}

export function ProposeTodosCard(props) {
  const items = parseProposedTodoItems(props.proposal?.details);
  if (!items) return props.fallback ?? null;
  return <ProposeTodosCardBody key={props.proposal?.cardId} {...props} items={items} />;
}
