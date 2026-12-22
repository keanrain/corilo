import { apiCall } from './api.js';

function validateMemory(snapshot) {
  if (!snapshot?.path || typeof snapshot.path !== 'string' ||
      typeof snapshot.content !== 'string' || !snapshot.revision ||
      typeof snapshot.revision !== 'string' || snapshot.truncated) {
    throw new Error('Invalid memory snapshot');
  }
  return snapshot;
}

const empty = { mem: null, draft: '', error: '', targetPath: '', busy: false };

// One editor per plugin activation. A draft always carries the path and
// revision it was based on, even while DSH has removed the panel entirely.
export function createMemoryEditor(request = apiCall) {
  const drafts = new Map();
  const listeners = new Set();
  let state = empty;
  let reading = null;
  let saving = null;

  function publish(patch) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function edit(draft) {
    const { mem, busy } = state;
    if (busy || !mem) return;
    if (draft === mem.content) drafts.delete(mem.path);
    else drafts.set(mem.path, { mem, draft });
    publish({ draft });
  }

  function review(path) {
    const cached = drafts.get(path);
    if (!cached || state.busy) return;
    publish({ ...cached, error: 'memoryPathChanged', targetPath: state.targetPath || state.mem?.path || '' });
    return load();
  }

  function leave() {
    reading?.abort();
    reading = null;
    // A write may already have reached disk. Let it settle across unmounts.
    if (!saving) publish(drafts.has(state.mem?.path) ? { busy: false } : empty);
  }

  async function load({ discard = false, switchTo = '' } = {}) {
    reading?.abort();
    const controller = new AbortController();
    reading = controller;
    publish({ busy: true });
    try {
      if (saving) await saving;
      if (controller.signal.aborted) return;
      const fresh = validateMemory(await request('memory/read', {}, controller.signal));
      if (controller.signal.aborted) return;

      const previous = state.mem?.path;
      const target = state.targetPath || previous;
      const confirmedDiscard = discard && fresh.path === target;
      if (drafts.has(previous) && previous !== fresh.path && !confirmedDiscard && switchTo !== fresh.path) {
        publish({ error: 'memoryPathChanged', targetPath: fresh.path });
        return;
      }
      if (confirmedDiscard) drafts.delete(previous);
      const cached = drafts.get(fresh.path);
      const verifiedWrite = cached?.unconfirmed && fresh.exists && cached.draft === fresh.content;
      if (cached && !verifiedWrite) {
        // Do not rebase an old draft onto a newer revision automatically.
        const error = fresh.revision === cached.mem.revision ? '' : 'memoryConflict';
        publish({ ...cached, error, targetPath: '' });
      } else {
        // A write whose acknowledgement was lost can be verified by rereading.
        drafts.delete(fresh.path);
        publish({ mem: fresh, draft: fresh.content, error: '', targetPath: '' });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      publish({ error: err.code === 'superagent/413' ? 'memoryTooLarge' : 'memoryReadFailed' });
    } finally {
      if (reading === controller) {
        reading = null;
        publish({ busy: false });
      }
    }
  }

  function save() {
    const { mem, draft, busy, error } = state;
    if (busy || !mem || draft === mem.content || (error && error !== 'memorySaveFailed')) return false;
    publish({ busy: true });
    saving = request('memory/write', { content: draft, expectedRevision: mem.revision })
      .then(result => {
        const saved = validateMemory(result);
        if (saved.path !== mem.path || saved.content !== draft) throw new Error('Unexpected write acknowledgement');
        drafts.delete(mem.path);
        publish({ mem: saved, error: '', targetPath: '' });
        return true;
      })
      .catch(err => {
        const pending = drafts.get(mem.path);
        if (pending && !err.code) pending.unconfirmed = true;
        publish({ error: err.code === 'superagent/409' ? 'memoryConflict' : 'memorySaveFailed' });
        return false;
      })
      .finally(() => {
        saving = null;
        publish({ busy: Boolean(reading) });
      });
    return saving;
  }

  return {
    edit, leave, load, review, save,
    getSnapshot: () => state,
    hasDrafts: () => drafts.size > 0,
    otherDrafts: () => [...drafts.keys()].filter(path => path !== state.mem?.path),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
