// Remembers which interface the server offers, so reopening the panel renders
// at once instead of flashing a loading line. The first request starts when the
// plugin loads; every later visit shows the remembered answer and re-checks it
// in the background. A transient failure keeps the last good answer; errors the
// caller marks as sticky (e.g. the data store changed) always surface.
export function createModeProbe(load, { sticky = () => false } = {}) {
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
