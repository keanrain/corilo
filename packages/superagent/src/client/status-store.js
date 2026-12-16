import { useSyncExternalStore } from 'react';
import { apiCall, onMutated } from './api.js';

const ACTIVE_POLL_MS = 5000;
const IDLE_POLL_MS = 15000;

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
      || a.updatedAt !== b.updatedAt
      || a.humanAction !== b.humanAction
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

function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return INITIAL_SNAPSHOT;
  const tasks = Array.isArray(raw.tasks)
    ? Object.freeze(raw.tasks.map((task) => Object.freeze({
      id: task.id,
      title: task.title || '',
      status: task.status || '',
      role: task.role || 'worker',
      updatedAt: task.updatedAt || '',
      humanAction: task.humanAction || '',
      workerSessionId: task.workerSessionId || null,
      workerParentSessionId: task.workerParentSessionId || null,
    })))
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

function isDocumentVisible() {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

export function createStatusStore({ fetchStatus = (signal) => apiCall('status', {}, signal) } = {}) {
  const listeners = new Set();
  let snapshot = INITIAL_SNAPSHOT;
  let timer = null;
  let inFlight = false;
  let pendingRefresh = false;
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

  function scheduleNext() {
    clearTimer();
    if (listeners.size === 0 || !isDocumentVisible()) return;
    const delay = (snapshot.active > 0 || snapshot.inbox > 0) ? ACTIVE_POLL_MS : IDLE_POLL_MS;
    timer = setTimeout(() => {
      timer = null;
      void refresh();
    }, delay);
  }

  async function refresh() {
    if (listeners.size === 0) return snapshot;
    if (inFlight) {
      pendingRefresh = true;
      return snapshot;
    }
    clearTimer();
    inFlight = true;
    try {
      const raw = await fetchStatus();
      applyRaw(raw);
    } catch {
      // Keep last known snapshot on transient fetch error and retry on schedule.
    } finally {
      inFlight = false;
      if (listeners.size > 0) {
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

  function start() {
    unsubMutated = onMutated(() => {
      if (isDocumentVisible()) {
        void refresh();
      }
    });
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      visibilityHandler = () => {
        if (isDocumentVisible()) {
          void refresh();
        } else {
          clearTimer();
        }
      };
      document.addEventListener('visibilitychange', visibilityHandler);
    }
    if (isDocumentVisible()) {
      void refresh();
    }
  }

  function stop() {
    clearTimer();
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
  };
}

export const statusStore = createStatusStore();

export function useStatusStore() {
  return useSyncExternalStore(statusStore.subscribe, statusStore.getSnapshot, statusStore.getSnapshot);
}
