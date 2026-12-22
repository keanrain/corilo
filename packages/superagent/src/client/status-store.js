import { useSyncExternalStore } from 'react';
import { apiCall, onMutated } from './api.js';

const ACTIVE_POLL_MS = 5000;
const IDLE_POLL_MS = 15000;

// Waiting and failed tasks stay visible but only change after a user action.
export function pollDelay(active) {
  return Number(active) > 0 ? ACTIVE_POLL_MS : IDLE_POLL_MS;
}
const LIVE_STATUSES = new Set(['queued', 'running', 'waiting_human']);

// Decision-inbox membership mirrors store.getDecisionInbox(): waiting_human and failed.
export function isInboxTask(task) {
  return Boolean(task) && (task.status === 'waiting_human' || task.status === 'failed');
}

// DSH animates both running and attention. Keep human decisions in the
// session panel with a static state and the full label in the hover card.
export function sessionActivityStatus(task, sessionId, masterSessionId) {
  if (!sessionId || !isTrackedTask(task)) return null;
  const ownWorker = sessionId === task.workerSessionId;
  const ownMain = sessionId === masterSessionId
    && (!task.workerParentSessionId || task.workerParentSessionId === sessionId);
  if (!ownWorker && !ownMain) return null;
  if (task.status === 'running' || task.status === 'failed') return task.status;
  return 'waiting';
}

function isTrackedTask(task) {
  return Boolean(task) && (LIVE_STATUSES.has(task.status) || isInboxTask(task));
}

function compactSummary(task) {
  const raw = task.summary ?? (task.status === 'failed' ? (task.error || task.lastSummary) : task.lastSummary);
  return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

const INITIAL_SNAPSHOT = Object.freeze({
  loaded: false,
  active: 0,
  running: 0,
  queued: 0,
  waitingHuman: 0,
  inbox: 0,
  paused: false,
  masterSessionId: null,
  tasks: Object.freeze([]),
});

function sameTasks(left, right) {
  if (left === right) return true;
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (
      a.id !== b.id
      || a.title !== b.title
      || a.status !== b.status
      || a.role !== b.role
      || a.createdAt !== b.createdAt
      || a.startedAt !== b.startedAt
      || a.updatedAt !== b.updatedAt
      || a.humanAction !== b.humanAction
      || a.summary !== b.summary
      || a.workerSessionId !== b.workerSessionId
      || a.workerParentSessionId !== b.workerParentSessionId
    ) {
      return false;
    }
  }
  return true;
}

function sameSnapshot(left, right) {
  if (left === right) return true;
  return left.loaded === right.loaded
    && left.active === right.active
    && left.running === right.running
    && left.queued === right.queued
    && left.waitingHuman === right.waitingHuman
    && left.inbox === right.inbox
    && left.paused === right.paused
    && left.masterSessionId === right.masterSessionId
    && sameTasks(left.tasks, right.tasks);
}

function normalizeTaskItem(task) {
  return Object.freeze({
    id: task.id,
    title: task.title || '',
    status: task.status || '',
    role: task.role || 'worker',
    createdAt: task.createdAt || null,
    startedAt: task.startedAt || null,
    updatedAt: task.updatedAt || '',
    humanAction: task.humanAction || '',
    summary: compactSummary(task),
    workerSessionId: task.workerSessionId || null,
    workerParentSessionId: task.workerParentSessionId || null,
  });
}

function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return INITIAL_SNAPSHOT;
  const tasks = Array.isArray(raw.tasks)
    ? Object.freeze(raw.tasks.map(normalizeTaskItem))
    : Object.freeze([]);
  return Object.freeze({
    loaded: true,
    active: Number(raw.active) || 0,
    running: Number(raw.running) || 0,
    queued: Number(raw.queued) || 0,
    waitingHuman: Number(raw.waitingHuman) || 0,
    inbox: Number(raw.inbox) || 0,
    paused: Boolean(raw.paused),
    masterSessionId: raw.masterSessionId || null,
    tasks,
  });
}

function statusSortRank(status) {
  if (status === 'waiting_human') return 0;
  if (status === 'failed' || status === 'done') return 1;
  if (status === 'running') return 2;
  return 3;
}

function extractLiveTasksFromOverview(overview, fallbackTasks) {
  const stats = overview?.stats || {};
  const activeCount = Number(stats.active) || 0;
  const inboxCount = Number(stats.inbox ?? stats.waiting_human) || 0;
  if (activeCount === 0 && inboxCount === 0) return [];

  const filter = overview?.status || 'all';
  if (filter === 'all' || filter === 'active') {
    const byId = new Map();
    for (const item of Array.isArray(overview?.tasks) ? overview.tasks : []) {
      if (isTrackedTask(item)) byId.set(item.id, item);
    }
    for (const item of Array.isArray(overview?.inbox) ? overview.inbox : []) {
      if (isTrackedTask(item) && !byId.has(item.id)) byId.set(item.id, item);
    }
    return [...byId.values()]
      .sort((a, b) => {
        const diff = statusSortRank(a.status) - statusSortRank(b.status);
        if (diff !== 0) return diff;
        return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      })
      .slice(0, 30);
  }

  // For filtered views ('attention' / 'finished'), keep prior live tasks unless only inbox items remain.
  if (activeCount === 0) {
    return (Array.isArray(overview?.inbox) ? overview.inbox : [])
      .filter(isInboxTask)
      .slice(0, 30);
  }
  return Array.isArray(fallbackTasks) ? fallbackTasks : [];
}

function isDocumentVisible() {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

export function createStatusStore({ fetchStatus = (signal) => apiCall('status', {}, signal) } = {}) {
  const listeners = new Set();
  let snapshot = INITIAL_SNAPSHOT;
  let timer = null;
  let inFlight = false;
  let pendingRefresh = false;
  let panelActive = false;
  let activeController = null;
  let unsubMutated = null;
  let visibilityHandler = null;

  function notify() {
    for (const listener of [...listeners]) {
      try { listener(); } catch {}
    }
  }

  function applyRaw(raw) {
    const next = normalizeSnapshot(raw);
    if (!sameSnapshot(snapshot, next)) {
      snapshot = next;
      notify();
    }
    return snapshot;
  }

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function abortInFlight() {
    if (activeController) {
      try { activeController.abort(); } catch {}
      activeController = null;
    }
  }

  function scheduleNext() {
    clearTimer();
    if (panelActive || listeners.size === 0 || !isDocumentVisible()) return;
    const delay = pollDelay(snapshot.active);
    timer = setTimeout(() => {
      timer = null;
      void refresh();
    }, delay);
  }

  async function refresh() {
    if (panelActive || listeners.size === 0) return snapshot;
    if (inFlight) {
      pendingRefresh = true;
      return snapshot;
    }
    clearTimer();
    inFlight = true;
    const controller = new AbortController();
    activeController = controller;
    try {
      const raw = await fetchStatus(controller.signal);
      if (!controller.signal.aborted) {
        applyRaw(raw);
      }
    } catch {
      // Keep last known snapshot on transient fetch error or abort and retry on schedule.
    } finally {
      if (activeController === controller) activeController = null;
      inFlight = false;
      if (!panelActive && listeners.size > 0) {
        if (pendingRefresh && isDocumentVisible()) {
          pendingRefresh = false;
          void refresh();
        } else {
          pendingRefresh = false;
          scheduleNext();
        }
      } else {
        pendingRefresh = false;
      }
    }
    return snapshot;
  }

  async function fetchOnce(signal) {
    const raw = await fetchStatus(signal);
    return applyRaw(raw);
  }

  function hydrateFromOverview(overview) {
    if (!overview || typeof overview !== 'object') return snapshot;
    const stats = overview.stats || {};
    const tasks = extractLiveTasksFromOverview(overview, snapshot.tasks);
    return applyRaw({
      active: Number(stats.active) || 0,
      running: Number(stats.running) || 0,
      queued: Number(stats.queued) || 0,
      waitingHuman: Number(stats.waiting_human) || 0,
      inbox: Number(stats.inbox ?? stats.attention) || 0,
      paused: Boolean(overview.paused),
      masterSessionId: overview.masterSessionId || null,
      tasks,
    });
  }

  function setPanelActive(active) {
    const next = Boolean(active);
    if (panelActive === next) return;
    panelActive = next;
    if (panelActive) {
      clearTimer();
      pendingRefresh = false;
      abortInFlight();
    } else if (listeners.size > 0 && isDocumentVisible()) {
      scheduleNext();
    }
  }

  function start() {
    unsubMutated = onMutated(() => {
      if (!panelActive && isDocumentVisible()) {
        void refresh();
      }
    });
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      visibilityHandler = () => {
        if (isDocumentVisible()) {
          if (!panelActive) void refresh();
        } else {
          clearTimer();
        }
      };
      document.addEventListener('visibilitychange', visibilityHandler);
    }
    if (!panelActive && isDocumentVisible()) {
      void refresh();
    }
  }

  function stop() {
    clearTimer();
    abortInFlight();
    pendingRefresh = false;
    unsubMutated?.();
    unsubMutated = null;
    if (visibilityHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', visibilityHandler);
      visibilityHandler = null;
    }
  }

  function subscribe(listener) {
    const wasEmpty = listeners.size === 0;
    listeners.add(listener);
    if (wasEmpty) start();
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) stop();
    };
  }

  function getSnapshot() {
    return snapshot;
  }

  return {
    subscribe,
    getSnapshot,
    refresh,
    fetchOnce,
    hydrateFromOverview,
    setPanelActive,
  };
}

export const statusStore = createStatusStore();

export function useStatusStore() {
  return useSyncExternalStore(statusStore.subscribe, statusStore.getSnapshot, statusStore.getSnapshot);
}
