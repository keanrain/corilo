import { PLANNER_READ_TIMEOUT_MS } from './planner-api.mjs';

export async function loadIdentity() {
  let result;
  try {
    const response = await fetch('api/corilo-todos/v2/identity', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' }, body: '{}',
      signal: AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS),
    });
    if (!response.ok) throw Error();
    result = await response.json();
  } catch {
    throw Error('任务连接失败，请刷新');
  }
  if (result?.ok !== true || result.value?.format !== 3 || typeof result.value.id !== 'string' || !result.value.id) {
    throw Error('任务不可用');
  }
  return result.value.id;
}

// Remembers the Planner database identity, so reopening the panel renders
// at once instead of flashing a loading line. The first request starts when the
// plugin loads; every later visit shows the remembered answer and re-checks it
// in the background. A transient failure keeps the last good answer; errors the
// caller marks as sticky (e.g. the data store changed) always surface.
export function createIdentityProbe(load, { sticky = () => false } = {}) {
  let state = { value: null, error: '' };
  let pending = null;
  const listeners = new Set();
  const set = next => { state = next; for (const listener of listeners) listener(); };
  return {
    refresh() {
      pending ??= Promise.resolve().then(load).then(
        value => { set({ value, error: '' }); },
        error => {
          const message = error?.message || String(error);
          if (state.value === null || sticky(error)) set({ value: state.value, error: message });
        },
      ).finally(() => { pending = null; });
      return pending;
    },
    snapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

// Loading text appears only when waiting lasts longer than this.
export const pendingDelay = 400;
