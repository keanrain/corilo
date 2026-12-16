import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { uiText, useTodosLocale } from './i18n.mjs';
import { createPlannerApi, PLANNER_READ_TIMEOUT_MS } from './planner-api.mjs';
import { Temporal, dayAt } from './planner-dates.mjs';
import { plannerRelativeDateLabel } from './planner-present.mjs';
import { deviceZone } from './planner-zone.mjs';
import { taskValue } from '../task-service.mjs';

const POLL_INTERVAL_MS = 30_000;
const MAX_BADGE_DISPLAY = 99;
const BARE_TRIGGER_TASK_CAP = 10;
const MAX_SERIALIZED_BODY_BYTES = 4096;

let selectionClickNonce = 0;

export function computeBadgeCount(overdueTasks = [], unreadNotifications = [], unreadReminders = 0) {
  const ids = new Set();
  for (const task of overdueTasks) {
    if (task?.id) ids.add(task.id);
  }
  for (const notification of unreadNotifications) {
    const key = notification?.source?.id || notification?.id;
    if (key) ids.add(key);
  }
  if (unreadNotifications.length === 0 && unreadReminders > 0) {
    return ids.size + unreadReminders;
  }
  return ids.size;
}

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

function readNotificationPermission() {
  if (typeof window === 'undefined' || typeof window.Notification === 'undefined') {
    return 'unsupported';
  }
  try {
    return window.Notification.permission || 'default';
  } catch {
    return 'unsupported';
  }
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
  let syncGen = 0;
  let pollAgain = false;

  let layoutService = null;
  let contextMenusService = null;

  const listeners = new Set();
  const externalMutationListeners = new Set();
  const openTaskListeners = new Set();
  const taskTitleCache = new Map();
  const activityDismissMap = new Map();

  const initialProbe = probe.snapshot();
  let lastPolledIdentity = null;

  let state = {
    identity: initialProbe.value ?? null,
    probeError: initialProbe.error || '',
    lastError: '',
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
            if (readNotificationPermission() === 'granted') {
              try {
                const notif = new window.Notification(n.source.title, {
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
            notifyToast(n.source.title, true, {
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

        const hasUnread = (summary?.unreadReminders ?? 0) > 0;
        const hasTodayOrOverdue = (summary?.views?.today ?? 0) > 0;

        let unreadNotifications = [];
        let todayTasks = [];
        if (hasUnread || hasTodayOrOverdue) {
          const [unreadRes, todayRes] = await Promise.all([
            hasUnread
              ? call('reminders/list', { unread: true }, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS))
              : Promise.resolve({ items: [] }),
            hasTodayOrOverdue
              ? call('tasks/list', { view: 'today', timeZone }, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS))
              : Promise.resolve({ items: [] }),
          ]);
          if (disposed || gen !== syncGen) {
            if (claimedAny && !disposed) {
              for (const listener of externalMutationListeners) listener();
            }
            return;
          }
          unreadNotifications = unreadRes?.items ?? [];
          todayTasks = todayRes?.items ?? [];
        }

        const overdueTasks = todayTasks.filter((t) => Boolean(t.classification?.overdue));
        for (const t of todayTasks) {
          if (t?.id && t?.title) taskTitleCache.set(t.id, t.title);
        }
        const unreadReminders = summary?.unreadReminders ?? unreadNotifications.length;
        const overdueCount = overdueTasks.length;

        setState({
          identity,
          probeError: '',
          lastError: '',
          summary,
          unreadNotifications,
          overdueTasks,
          todayTasks,
          unreadReminders,
          overdueCount,
          badgeCount: computeBadgeCount(overdueTasks, unreadNotifications, unreadReminders),
        });

        if (claimedAny) {
          for (const listener of externalMutationListeners) listener();
        }
      } catch (error) {
        if (!disposed && gen === syncGen) {
          setState({
            lastError: error?.message || uiText('任务连接失败，请刷新'),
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
    const hasUnread = (summary.unreadReminders ?? 0) > 0;
    const hasTodayOrOverdue = (summary.views?.today ?? 0) > 0;

    let nextTodayTasks = state.todayTasks;
    let nextOverdueTasks = state.overdueTasks;
    let needTodayFetch = false;

    if (Array.isArray(todayItems)) {
      nextTodayTasks = todayItems;
      nextOverdueTasks = todayItems.filter((t) => Boolean(t.classification?.overdue));
      for (const t of todayItems) {
        if (t?.id && t?.title) taskTitleCache.set(t.id, t.title);
      }
    } else if (!hasTodayOrOverdue) {
      nextTodayTasks = [];
      nextOverdueTasks = [];
    } else {
      needTodayFetch =
        mutated ||
        (state.summary?.views?.today ?? -1) !== (summary.views?.today ?? 0) ||
        state.todayTasks.length === 0;
    }

    let nextUnreadNotifications = state.unreadNotifications;
    let needUnreadFetch = false;
    if (!hasUnread) {
      nextUnreadNotifications = [];
    } else {
      needUnreadFetch =
        mutated ||
        (state.summary?.unreadReminders ?? -1) !== (summary.unreadReminders ?? 0) ||
        state.unreadNotifications.length === 0;
    }

    const unreadReminders = summary.unreadReminders ?? nextUnreadNotifications.length;
    const overdueCount = nextOverdueTasks.length;

    setState({
      identity,
      probeError: '',
      lastError: '',
      summary,
      unreadNotifications: nextUnreadNotifications,
      overdueTasks: nextOverdueTasks,
      todayTasks: nextTodayTasks,
      unreadReminders,
      overdueCount,
      badgeCount: computeBadgeCount(nextOverdueTasks, nextUnreadNotifications, unreadReminders),
    });

    if ((needTodayFetch || needUnreadFetch) && identity) {
      if (polling) {
        pollAgain = true;
      } else {
        const call = getApi(identity);
        const timeZone = deviceZone();
        void Promise.all([
          needUnreadFetch
            ? call('reminders/list', { unread: true }, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS)).catch(() => null)
            : Promise.resolve(null),
          needTodayFetch
            ? call('tasks/list', { view: 'today', timeZone }, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS)).catch(() => null)
            : Promise.resolve(null),
        ]).then(([unreadRes, todayRes]) => {
          if (disposed || gen !== syncGen || state.identity !== identity) return;
          const patch = {};
          if (unreadRes) {
            patch.unreadNotifications = unreadRes.items ?? [];
          }
          if (todayRes) {
            const items = todayRes.items ?? [];
            patch.todayTasks = items;
            patch.overdueTasks = items.filter((t) => Boolean(t.classification?.overdue));
            patch.overdueCount = patch.overdueTasks.length;
            for (const t of items) {
              if (t?.id && t?.title) taskTitleCache.set(t.id, t.title);
            }
          }
          if (Object.keys(patch).length > 0) {
            const finalOverdueTasks = patch.overdueTasks ?? state.overdueTasks;
            const finalUnreadNotifications = patch.unreadNotifications ?? state.unreadNotifications;
            patch.badgeCount = computeBadgeCount(
              finalOverdueTasks,
              finalUnreadNotifications,
              state.unreadReminders,
            );
            setState(patch);
          }
        });
      }
    }
  }

  function notifyExternalMutation() {
    for (const listener of externalMutationListeners) listener();
    void poll({ claim: false });
  }

  function notifyPlannerMutation() {
    void poll({ claim: false });
  }

  function activityDismissKey(sessionId, itemId) {
    return `${sessionId ?? ''}:${itemId ?? ''}`;
  }

  function registerActivityDismiss(sessionId, itemId, dismiss) {
    let sid = sessionId;
    let iid = itemId;
    let fn = dismiss;
    if (typeof itemId === 'function' && dismiss === undefined) {
      sid = '';
      iid = sessionId;
      fn = itemId;
    }
    if (!iid || typeof fn !== 'function') return () => {};
    const key = activityDismissKey(sid, iid);
    activityDismissMap.set(key, fn);
    return () => {
      if (activityDismissMap.get(key) === fn) {
        activityDismissMap.delete(key);
      }
    };
  }

  function dismissActivityOverlay(sessionId, itemId) {
    let sid = sessionId;
    let iid = itemId;
    if (itemId === undefined) {
      sid = '';
      iid = sessionId;
    }
    const exactKey = iid ? activityDismissKey(sid, iid) : null;
    let fn = exactKey ? activityDismissMap.get(exactKey) : undefined;
    if (!fn && sid) {
      const prefix = `${sid}:`;
      for (const [key, candidate] of activityDismissMap) {
        if (key.startsWith(prefix)) {
          fn = candidate;
          break;
        }
      }
    }
    try {
      fn?.();
    } catch {}
  }

  async function completeActivityItem(entry) {
    if (!entry) return;
    const call = await ensureApi();
    const wasOpen = entry.task?.status !== 'done';
    if (wasOpen) {
      await call('tasks/update', { id: entry.taskId, patch: { status: 'done' } });
    }
    for (const notificationId of entry.notificationIds) {
      await call('reminders/read', { id: notificationId }).catch(() => {});
    }
    notifyExternalMutation();
    if (wasOpen) {
      const title = entry.task?.title || taskTitleCache.get(entry.taskId) || '';
      notifyToast(uiText('已完成：{title}', { title }), true, {
        label: uiText('撤销'),
        failureLabel: uiText('撤销失败'),
        run: async () => {
          const undoCall = await ensureApi();
          await undoCall('tasks/update', { id: entry.taskId, patch: { status: 'open' } });
          notifyExternalMutation();
        },
      });
    }
  }

  async function rescheduleActivityItemToTomorrow(entry) {
    if (!entry) return;
    const call = await ensureApi();
    const zone = deviceZone();
    const latest = await call('tasks/read', { id: entry.taskId });
    const previousSchedule = {
      startAt: latest.startAt ?? null,
      endAt: latest.endAt ?? null,
      allDay: Boolean(latest.allDay),
      reminderAt: latest.reminderAt ?? null,
    };
    const patch = tomorrowPatchForTask(latest, zone);
    await call('tasks/update', { id: entry.taskId, patch });
    for (const notificationId of entry.notificationIds) {
      await call('reminders/read', { id: notificationId }).catch(() => {});
    }
    notifyExternalMutation();
    const title = latest?.title || entry.task?.title || taskTitleCache.get(entry.taskId) || '';
    notifyToast(uiText('已推迟到明天：{title}', { title }), true, {
      label: uiText('撤销'),
      failureLabel: uiText('撤销失败'),
      run: async () => {
        const undoCall = await ensureApi();
        await undoCall('tasks/update', { id: entry.taskId, patch: previousSchedule });
        notifyExternalMutation();
      },
    });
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
    refresh: async () => {
      await probe.refresh();
      return poll({ claim: false });
    },
    claimNow: () => poll({ claim: true }),
    syncFromPlanner,
    openPanel,
    openTask,
    notifyToast,
    notifyExternalMutation,
    notifyPlannerMutation,
    registerActivityDismiss,
    dismissActivityOverlay,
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
      activityDismissMap.clear();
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

function TaskTriggerIcon({ size = 16, className }) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="m8 12 3 3 5-6" />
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

function TodoActivityItemActions({ itemId, dismissOverlay, controller, sessionId }) {
  useTodosLocale();
  useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (typeof dismissOverlay !== 'function') return;
    return controller.registerActivityDismiss?.(sessionId, itemId, dismissOverlay);
  }, [controller, sessionId, itemId, dismissOverlay]);

  const entry = controller.getActivityEntry(itemId);
  if (!entry) return null;

  const taskTitle = entry.task?.title || '';
  const completeLabel = uiText('完成：{title}', { title: taskTitle });
  const tomorrowLabel = uiText('推迟到明天：{title}', { title: taskTitle });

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
        title={completeLabel}
        aria-label={completeLabel}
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
        title={tomorrowLabel}
        aria-label={tomorrowLabel}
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

function TodoActivityItemContent({ itemId, dismissOverlay, controller, sessionId }) {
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
            if (typeof dismissOverlay === 'function') {
              try {
                dismissOverlay();
              } catch {}
            } else {
              controller.dismissActivityOverlay?.(sessionId, entry.id);
            }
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
        inject: (sessionId) => ({ controller, sessionId }),
      },
      TodoActivityItemActions,
    ),
  );

  ctx.slots.inject('conversation.session.panel.activity.item.content', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.panel.activity.item.content',
        key: 'corilo-todos-reminders',
        inject: (sessionId) => ({ controller, sessionId }),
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
            return title ? `@task:${title}` : `@task:${ref}`;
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
            controller.notifyToast(error?.message || uiText('打开失败'), false);
          });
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
        order: 30,
        inject: () => ({ controller }),
      },
      AddSelectionToTodosAction,
    ),
  );

  // 6. Action Card UI for corilo_propose_todos.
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

  // 7. Native DSH Settings section & icon (guarded so minimal tests without settings shell never fail).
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
      strokeWidth="1.7"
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
  const identityPrefix = snap.identity ? snap.identity.slice(0, 8) : '';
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
      value: hasStats ? snap.unreadReminders : '—',
      alert: hasStats && snap.unreadReminders > 0,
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
      controller.notifyToast(error?.message || uiText('导出失败'), false);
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
              <div className="corilo-todos-settings-row-title">{uiText('Planner v3 数据库')}</div>
              <p className={`corilo-todos-settings-row-desc${offline ? ' is-error' : ''}`}>
                {offline
                  ? uiText(errorText)
                  : connected
                    ? uiText('本地 SQLite · 标识 {id}', { id: identityPrefix })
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
                  '提醒持久化保存在本地 SQLite 中；浏览器弹窗需要授予通知权限并保持页面打开，暂不支持外部推送。',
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
        setErrorMsg(typeof hostError === 'string' && hostError ? hostError : tr('添加待办失败'));
      } else if (result.status === 'refused') {
        setErrorMsg(actionCardRefusalMessage(result.reason, tr));
      } else if (result.status === 'unconfirmed') {
        setErrorMsg(tr('操作结果未确认，请检查待办列表'));
      }
    } catch (error) {
      setErrorMsg(error?.message || tr('添加待办失败'));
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
      setErrorMsg(error?.message || tr('操作失败'));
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
                    reason: tr(partialErrors[0]),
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

  const hostFailure =
    phase === 'failed' && typeof decision?.data?.error === 'string' && decision.data.error
      ? decision.data.error
      : phase === 'failed'
        ? tr('添加待办失败')
        : '';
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
