import React, { useState, useSyncExternalStore } from 'react';
import { uiText, useTodosLocale } from './i18n.mjs';
import { createPlannerApi, PLANNER_READ_TIMEOUT_MS } from './planner-api.mjs';
import { Temporal, dayAt } from './planner-dates.mjs';
import { plannerRelativeDateLabel } from './planner-present.mjs';
import { deviceZone } from './planner-zone.mjs';

const POLL_INTERVAL_MS = 30_000;
const MAX_BADGE_DISPLAY = 99;

function priorityLabel(priority) {
  if (priority === 'urgent') return uiText('紧急');
  if (priority === 'high') return uiText('高');
  return uiText('普通');
}

function formatDueText(task, language, zone) {
  if (!task?.startAt) return '';
  if (task.allDay) return task.startAt;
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
  const body = [...trimmed].slice(0, 20000).join('');
  return { title, body };
}

function selectionRequestId(title, body) {
  const input = `${title}\n${body}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((ch + i) & 0xffff), 0x01000193) >>> 0;
  }
  return `sel-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}-${input.length}`;
}

function tomorrowPatchForTask(task, zone) {
  const nowIso = Temporal.Now.instant().toString();
  const today = dayAt(nowIso, zone);
  const tomorrow = Temporal.PlainDate.from(today).add({ days: 1 }).toString();

  if (task.allDay || !task.startAt) {
    const patch = { startAt: tomorrow, allDay: true, endAt: null };
    if (task.allDay && task.startAt) {
      if (task.endAt) {
        const days = Temporal.PlainDate.from(task.startAt).until(task.endAt).days;
        patch.endAt = Temporal.PlainDate.from(tomorrow).add({ days }).toString();
      }
      if (task.reminderAt) {
        const deltaDays = Temporal.PlainDate.from(task.startAt).until(tomorrow).days;
        patch.reminderAt = Temporal.Instant.from(task.reminderAt)
          .toZonedDateTimeISO(zone)
          .add({ days: deltaDays })
          .toInstant()
          .toString();
      }
    }
    return patch;
  }

  const origZdt = Temporal.Instant.from(task.startAt).toZonedDateTimeISO(zone);
  const nextZdt = Temporal.PlainDate.from(tomorrow).toZonedDateTime({
    timeZone: zone,
    plainTime: origZdt.toPlainTime(),
  });
  const nextStart = nextZdt.toInstant().toString();
  const patch = { startAt: nextStart, allDay: false, endAt: null };
  if (task.endAt) {
    const durationMs =
      Temporal.Instant.from(task.endAt).epochMilliseconds -
      Temporal.Instant.from(task.startAt).epochMilliseconds;
    patch.endAt = nextZdt.toInstant().add({ milliseconds: durationMs }).toString();
  }
  if (task.reminderAt) {
    const offsetMs =
      Temporal.Instant.from(task.reminderAt).epochMilliseconds -
      Temporal.Instant.from(task.startAt).epochMilliseconds;
    patch.reminderAt = nextZdt.toInstant().add({ milliseconds: offsetMs }).toString();
  }
  return patch;
}

function buildActivityProjection(state, language) {
  const zone = deviceZone();
  const byId = new Map();
  const items = [];

  for (const notification of state.unreadNotifications) {
    const source = notification.source;
    if (!source?.id) continue;
    const key = source.id;
    let entry = byId.get(key);
    if (!entry) {
      entry = {
        id: key,
        taskId: source.id,
        task: source,
        notificationIds: [],
        missed: false,
        reminderAt: notification.createdAt || source.reminderAt || null,
        isReminder: true,
        isOverdue: false,
      };
      byId.set(key, entry);
    }
    entry.notificationIds.push(notification.id);
    if (notification.missed) entry.missed = true;
    if (!entry.reminderAt) entry.reminderAt = notification.createdAt || source.reminderAt || null;
  }

  for (const task of state.overdueTasks) {
    if (!task?.id) continue;
    let entry = byId.get(task.id);
    if (!entry) {
      entry = {
        id: task.id,
        taskId: task.id,
        task,
        notificationIds: [],
        missed: false,
        reminderAt: task.reminderAt || null,
        isReminder: false,
        isOverdue: true,
      };
      byId.set(task.id, entry);
    } else {
      entry.task = task;
      entry.isOverdue = true;
    }
  }

  for (const entry of byId.values()) {
    const { task, isReminder, isOverdue, missed, reminderAt } = entry;
    const statusText =
      isReminder && isOverdue
        ? uiText('提醒与逾期')
        : isReminder
          ? uiText(missed ? '离线期间到期' : '提醒已触发')
          : uiText('逾期截止');
    const dueLabel = formatDueText(task, language, zone);
    const reminderLabel = reminderAt ? plannerRelativeDateLabel(reminderAt, language, zone) : '';
    const descLines = [];
    if (dueLabel) descLines.push(`${uiText('日期')}: ${dueLabel}`);
    if (isReminder && reminderLabel) descLines.push(`${uiText('提醒')}: ${reminderLabel}`);
    if (task.listName) descLines.push(`${uiText('清单')}: ${task.listName}`);
    if (task.priority && task.priority !== 'normal') {
      descLines.push(`${uiText('优先级')}: ${priorityLabel(task.priority)}`);
    }
    if (task.body) descLines.push(task.body.slice(0, 160));
    const timeLabel = reminderLabel || dueLabel || null;

    items.push({
      id: entry.id,
      status: 'attention',
      text: task.title,
      time: timeLabel,
      action: { kind: 'expand' },
      details: {
        title: task.title,
        statusText,
        description: descLines.length ? descLines : undefined,
      },
    });
  }

  return { items, byId };
}

export function createTodosRootController(ctx, probe) {
  let disposed = false;
  let apiIdentity = null;
  let apiCall = null;
  let polling = null;
  let claiming = null;
  let pendingOpenTask = null;

  let layoutService = null;
  let contextMenusService = null;

  const listeners = new Set();
  const externalMutationListeners = new Set();
  const openTaskListeners = new Set();
  const taskTitleCache = new Map();

  let state = {
    identity: null,
    summary: null,
    unreadNotifications: [],
    overdueTasks: [],
    todayTasks: [],
    unreadReminders: 0,
    overdueCount: 0,
    badgeCount: 0,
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
    claiming = (async () => {
      let claimedAny = false;
      try {
        let hasMore = true;
        while (hasMore && !disposed) {
          const p = await call('reminders/claim', {}, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS));
          const items = p?.items ?? [];
          if (items.length > 0) claimedAny = true;
          for (const n of items) {
            if (!n?.source) continue;
            if (n.source.id && n.source.title) taskTitleCache.set(n.source.id, n.source.title);
            if (
              typeof window !== 'undefined' &&
              'Notification' in window &&
              Notification.permission === 'granted'
            ) {
              try {
                const notif = new Notification(n.source.title, {
                  tag: n.id,
                  body: uiText('可里站内提醒，请打开页面查看'),
                });
                notif.onclick = () => {
                  try {
                    window.focus();
                  } catch {}
                  void openTask(n.source.id).catch(() => {});
                };
              } catch {}
            }
            notifyToast(n.source.title, false, {
              label: uiText('查看'),
              failureLabel: uiText('打开失败'),
              run: () => openTask(n.source.id),
            });
          }
          hasMore = Boolean(p?.hasMore);
        }
      } catch {}
      return claimedAny;
    })().finally(() => {
      claiming = null;
    });
    return claiming;
  }

  async function poll({ claim = true } = {}) {
    if (disposed) return;
    const identity = probe.snapshot().value;
    if (!identity) return;
    if (polling) return polling;
    const call = getApi(identity);
    polling = (async () => {
      try {
        const timeZone = deviceZone();
        const signal = AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS);
        const claimedAny = claim ? await claimReminders(call) : false;
        if (disposed) return;
        const summary = await call('tasks/summary', { timeZone }, signal);
        if (disposed) return;

        const hasUnread = (summary?.unreadReminders ?? 0) > 0;
        const hasTodayOrOverdue = (summary?.views?.today ?? 0) > 0;

        const [unreadRes, todayRes] = await Promise.all([
          hasUnread
            ? call('reminders/list', { unread: true }, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS))
            : Promise.resolve({ items: [] }),
          hasTodayOrOverdue
            ? call('tasks/list', { view: 'today', timeZone }, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS))
            : Promise.resolve({ items: [] }),
        ]);
        if (disposed) return;

        const unreadNotifications = unreadRes?.items ?? [];
        const todayTasks = todayRes?.items ?? [];
        const overdueTasks = todayTasks.filter((t) => Boolean(t.classification?.overdue));
        for (const t of todayTasks) {
          if (t?.id && t?.title) taskTitleCache.set(t.id, t.title);
        }
        const unreadReminders = summary?.unreadReminders ?? unreadNotifications.length;
        const overdueCount = overdueTasks.length;

        setState({
          identity,
          summary,
          unreadNotifications,
          overdueTasks,
          todayTasks,
          unreadReminders,
          overdueCount,
          badgeCount: unreadReminders + overdueCount,
        });

        if (claimedAny) {
          for (const listener of externalMutationListeners) listener();
        }
      } catch {}
    })().finally(() => {
      polling = null;
    });
    return polling;
  }

  function notifyExternalMutation() {
    for (const listener of externalMutationListeners) listener();
    void poll({ claim: false });
  }

  function notifyPlannerMutation() {
    void poll({ claim: false });
  }

  async function completeActivityItem(entry) {
    if (!entry) return;
    const call = await ensureApi();
    if (entry.task?.status !== 'done') {
      await call('tasks/update', { id: entry.taskId, patch: { status: 'done' } });
    }
    for (const notificationId of entry.notificationIds) {
      await call('reminders/read', { id: notificationId }).catch(() => {});
    }
    notifyExternalMutation();
  }

  async function rescheduleActivityItemToTomorrow(entry) {
    if (!entry) return;
    const call = await ensureApi();
    const zone = deviceZone();
    const latest = await call('tasks/read', { id: entry.taskId });
    const patch = tomorrowPatchForTask(latest, zone);
    await call('tasks/update', { id: entry.taskId, patch });
    for (const notificationId of entry.notificationIds) {
      await call('reminders/read', { id: notificationId }).catch(() => {});
    }
    notifyExternalMutation();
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
    }
  });

  const unsubProbe = probe.subscribe(() => {
    const id = probe.snapshot().value;
    if (id && id !== state.identity) {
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

  // Cached activity projection keyed by state + locale revision.
  let cachedState = null;
  let cachedLocaleRev = -1;
  let cachedProjection = { items: [], byId: new Map() };

  function getActivityProjection() {
    const localeSnap = ctx.locale?.getSnapshot?.();
    const rev = localeSnap?.revision ?? 0;
    const lang = localeSnap?.active ?? 'zh';
    if (state !== cachedState || rev !== cachedLocaleRev) {
      cachedState = state;
      cachedLocaleRev = rev;
      cachedProjection = buildActivityProjection(state, lang);
    }
    return cachedProjection;
  }

  const activityObservable = {
    getSnapshot: () => getActivityProjection().items,
    subscribe: (listener) => {
      listeners.add(listener);
      const offLocale = ctx.locale?.subscribe?.(listener);
      return () => {
        listeners.delete(listener);
        offLocale?.();
      };
    },
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ensureApi,
    poll,
    claimNow: () => poll({ claim: true }),
    openPanel,
    openTask,
    notifyToast,
    notifyExternalMutation,
    notifyPlannerMutation,
    completeActivityItem,
    rescheduleActivityItemToTomorrow,
    taskTitleCache,
    activityObservable,
    getActivityEntry: (itemId) => getActivityProjection().byId.get(itemId),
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

function TodoActivityIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

function TodoSidebarBadge({ wide, controller }) {
  useTodosLocale();
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const count = snap.badgeCount;
  if (!count || count <= 0) return null;
  const label = count > MAX_BADGE_DISPLAY ? `${MAX_BADGE_DISPLAY}+` : String(count);
  return (
    <span className="corilo-todos-nav-badge" data-wide={wide ? 'true' : undefined}>
      {wide ? (
        <span className="corilo-todos-nav-pill" aria-hidden="true">{label}</span>
      ) : (
        <span className="corilo-todos-nav-dot" aria-hidden="true" />
      )}
      <span className="corilo-todos-sr-only">{uiText('{count} 项待处理提醒或逾期任务', { count })}</span>
    </span>
  );
}

function TodoActivityItemActions({ itemId, dismissOverlay, controller }) {
  useTodosLocale();
  useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [busy, setBusy] = useState(false);
  const entry = controller.getActivityEntry(itemId);
  if (!entry) return null;

  async function runAction(fn) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (error) {
      controller.notifyToast(error?.message || uiText('操作失败'), false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="corilo-todos-activity-actions" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="corilo-todos-activity-btn corilo-todos-activity-btn-primary"
        disabled={busy}
        onClick={(e) => {
          e.stopPropagation();
          void runAction(() => controller.completeActivityItem(entry));
        }}
      >
        {uiText('完成')}
      </button>
      <button
        type="button"
        className="corilo-todos-activity-btn"
        disabled={busy}
        onClick={(e) => {
          e.stopPropagation();
          void runAction(() => controller.rescheduleActivityItemToTomorrow(entry));
        }}
      >
        {uiText('明天')}
      </button>
    </span>
  );
}

function TodoActivityItemContent({ itemId, controller }) {
  const language = useTodosLocale();
  useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const entry = controller.getActivityEntry(itemId);
  if (!entry) return null;

  const zone = deviceZone();
  const { task, isReminder, isOverdue, missed, reminderAt } = entry;
  const dueLabel = formatDueText(task, language, zone);
  const reminderLabel = reminderAt ? plannerRelativeDateLabel(reminderAt, language, zone) : '';

  return (
    <div className="corilo-todos-activity-content">
      <div className="corilo-todos-activity-meta">
        {isReminder && (
          <span className="corilo-todos-activity-tag">
            {uiText(missed ? '离线期间到期' : '提醒已触发')}
            {reminderLabel ? ` · ${reminderLabel}` : ''}
          </span>
        )}
        {isOverdue && (
          <span className="corilo-todos-activity-tag">
            {uiText('逾期截止')}
            {dueLabel ? ` · ${dueLabel}` : ''}
          </span>
        )}
        {!isOverdue && dueLabel && (
          <span className="corilo-todos-activity-tag">{dueLabel}</span>
        )}
        {task.listName && (
          <span className="corilo-todos-activity-tag">{task.listName}</span>
        )}
        {task.priority && task.priority !== 'normal' && (
          <span className="corilo-todos-activity-tag">{priorityLabel(task.priority)}</span>
        )}
      </div>
      {task.body ? <p className="corilo-todos-activity-body">{task.body}</p> : null}
      <div className="corilo-todos-activity-footer">
        <button
          type="button"
          className="corilo-todos-activity-btn"
          onClick={() => {
            void controller.openTask(entry.taskId).catch((error) => {
              controller.notifyToast(error?.message || uiText('打开失败'), false);
            });
          }}
        >
          {uiText('打开待办')}
        </button>
      </div>
    </div>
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
            controller.notifyToast(error?.message || uiText('添加待办失败'), false);
          }
        })();
      }}
    >
      {uiText('加入待办')}
    </button>
  );
}

export function registerNativeIntegrations(ctx, controller) {
  // 1. Sidebar trailing badge (non-interactive inline span, id matches 'corilo-todos').
  ctx.slots.inject('sidebar.panellist.trailing', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist.trailing',
        id: 'corilo-todos',
        inject: () => ({ controller }),
      },
      TodoSidebarBadge,
    ),
  );

  // 2. Topbar Dynamic Island & Session Panel activity + keyed slots.
  ctx.inject(['sessionPanelActivities'], (scope) => {
    scope.effect(() =>
      scope.sessionPanelActivities.register({
        id: 'corilo-todos-reminders',
        title: () => uiText('待办提醒'),
        order: 180,
        showOnIsland: true,
        observe: () => controller.activityObservable,
      }),
    );
  });

  ctx.slots.inject('conversation.session.panel.activity.icon', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.panel.activity.icon',
        key: 'corilo-todos-reminders',
      },
      TodoActivityIcon,
    ),
  );

  ctx.slots.inject('conversation.session.panel.activity.item.actions', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.panel.activity.item.actions',
        key: 'corilo-todos-reminders',
        inject: () => ({ controller }),
      },
      TodoActivityItemActions,
    ),
  );

  ctx.slots.inject('conversation.session.panel.activity.item.content', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.panel.activity.item.content',
        key: 'corilo-todos-reminders',
        inject: () => ({ controller }),
      },
      TodoActivityItemContent,
    ),
  );

  // 3. Bare /todo command decoration -> popupSelect of today/overdue tasks + Open Todos.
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

  // 4. @task input trigger source with required ReferenceCodec and openReference.
  ctx.inject(['inputTriggers'], (scope) => {
    scope.effect(() =>
      scope.inputTriggers.registerSource({
        trigger: '@',
        name: 'corilo-task',
        order: 25,
        showGroupTitle: false,
        async candidates(_session, { query, signal }) {
          try {
            const call = await controller.ensureApi();
            const zone = deviceZone();
            const language = ctx.locale?.getSnapshot?.()?.active ?? 'zh';
            const section = uiText('待办');
            const res = await call(
              'tasks/list',
              { view: 'all', query: query ?? '', timeZone: zone },
              signal,
            );
            if (signal?.aborted) return [];
            return (res?.items ?? []).slice(0, 30).map((task) => {
              controller.taskTitleCache.set(task.id, task.title);
              const parts = [];
              const due = formatDueText(task, language, zone);
              if (due) parts.push(due);
              if (task.listName) parts.push(task.listName);
              if (task.priority && task.priority !== 'normal') {
                parts.push(priorityLabel(task.priority));
              }
              return {
                name: task.id,
                label: task.title,
                description: parts.length ? parts.join(' · ') : uiText('收集箱'),
                icon: 'file',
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
            return title ? `@task:${title}` : `@task:${ref}`;
          },
          async serialize(ref, signal) {
            const call = await controller.ensureApi();
            const task = await call('tasks/read', { id: ref }, signal);
            if (task?.title) controller.taskTitleCache.set(ref, task.title);
            return `[Task: ${task.title} | status: ${task.status} | priority: ${task.priority} | startAt: ${task.startAt ?? 'none'}]`;
          },
        },
        openReference(_session, { ref }) {
          void controller.openTask(ref).catch(() => {});
          return true;
        },
      }),
    );
  });

  // 5. Chat text selection action: "Add to Todos".
  ctx.slots.inject('conversation.chat.selection-actions', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.selection-actions',
        id: 'corilo-todos-add',
        order: 20,
        inject: () => ({ controller }),
      },
      AddSelectionToTodosAction,
    ),
  );
}
