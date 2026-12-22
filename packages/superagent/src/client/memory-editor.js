import { apiCall } from './api.js';

function validateMemory(snapshot) {
  if (
    snapshot && typeof snapshot.path === 'string' &&
    typeof snapshot.content === 'string' && !snapshot.truncated &&
    (!snapshot.revision || typeof snapshot.revision !== 'string')
  ) {
    const err = new Error('Missing memory revision');
    err.code = 'superagent/host-outdated';
    throw err;
  }
  if (!snapshot?.path || typeof snapshot.path !== 'string' ||
      typeof snapshot.content !== 'string' || !snapshot.revision ||
      typeof snapshot.revision !== 'string' || snapshot.truncated) {
    throw new Error('Invalid memory snapshot');
  }
  return snapshot;
}

// One editor per plugin activation. A draft always carries the path and
// revision it was based on, even while DSH has removed the panel entirely.
export function createMemoryEditor(request = apiCall) {
  const drafts = new Map();
  const listeners = new Set();
  let state = { mem: null, error: '', errorDetail: '', errorDetailKey: '', targetPath: '' };
  let reading = null;
  let saving = null;

  // Derive the UI and save guard from the same draft and pending requests.
  function publish({
    mem = state.mem,
    error = state.error,
    errorDetail = state.errorDetail,
    errorDetailKey = state.errorDetailKey,
    targetPath = state.targetPath,
  } = {}) {
    const cached = drafts.get(mem?.path);
    const busy = !!(reading || saving);
    const mustReload = !!error && error !== 'memorySaveFailed';
    state = {
      mem: cached?.mem ?? mem,
      draft: cached?.draft ?? mem?.content ?? '',
      dirty: !!cached,
      otherDrafts: [...drafts.keys()].filter(path => path !== mem?.path),
      error, errorDetail, errorDetailKey, targetPath, busy, mustReload,
      canSave: !!cached && !busy && !mustReload,
    };
    for (const listener of listeners) listener();
  }
  publish();

  function edit(draft) {
    const { mem, busy } = state;
    if (busy || !mem) return;
    if (draft === mem.content) drafts.delete(mem.path);
    else drafts.set(mem.path, { mem, draft });
    publish();
  }

  function review(path) {
    const cached = drafts.get(path);
    if (!cached || state.busy) return;
    publish({ mem: cached.mem, error: 'memoryPathChanged', errorDetail: '', errorDetailKey: '', targetPath: state.targetPath || state.mem?.path || '' });
    return load();
  }

  function leave() {
    reading?.abort();
    reading = null;
    // A write may already have reached disk. Let it settle across unmounts.
    if (!saving && !state.dirty) publish({ mem: null, error: '', errorDetail: '', errorDetailKey: '', targetPath: '' });
    else publish();
  }

  function reconcile(fresh, { discard, switchTo }) {
    const previous = state.mem?.path;
    const confirmedDiscard = discard && fresh.path === (state.targetPath || previous);
    if (state.dirty && previous !== fresh.path && !confirmedDiscard && switchTo !== fresh.path) {
      return { error: 'memoryPathChanged', errorDetail: '', errorDetailKey: '', targetPath: fresh.path };
    }
    if (confirmedDiscard) drafts.delete(previous);
    const cached = drafts.get(fresh.path);
    // A write whose acknowledgement was lost can be verified by rereading.
    const verified = cached?.unconfirmed && fresh.exists && cached.draft === fresh.content;
    if (verified) drafts.delete(fresh.path);
    const conflict = cached && !verified && cached.mem.revision !== fresh.revision;
    return { mem: fresh, error: conflict ? 'memoryConflict' : '', errorDetail: '', errorDetailKey: '', targetPath: '' };
  }

  async function load(options = {}) {
    reading?.abort();
    const controller = new AbortController();
    reading = controller;
    publish();
    let next;
    try {
      if (saving) await saving;
      if (controller.signal.aborted) return;
      const fresh = validateMemory(await request('memory/read', {}, controller.signal));
      if (!controller.signal.aborted) next = reconcile(fresh, options);
    } catch (err) {
      const errorKey = err?.code === 'superagent/413' ? 'memoryTooLarge' : 'memoryReadFailed';
      const errorDetailKey = err?.code === 'superagent/host-outdated' ? 'memoryHostOutdated' : '';
      const errorDetail = !errorDetailKey && err?.code && err.code !== 'superagent/413' && typeof err.message === 'string'
        ? err.message.trim()
        : '';
      next = { error: errorKey, errorDetail, errorDetailKey };
    } finally {
      if (reading === controller) {
        reading = null;
        publish(next);
      }
    }
  }

  async function write(pending) {
    const { mem, draft } = pending;
    try {
      const saved = validateMemory(await request('memory/write', { content: draft, expectedRevision: mem.revision }));
      if (saved.path !== mem.path || saved.content !== draft) throw new Error('Unexpected write acknowledgement');
      drafts.delete(mem.path);
      publish({ mem: saved, error: '', errorDetail: '', errorDetailKey: '', targetPath: '' });
      return true;
    } catch (err) {
      if (!err.code) pending.unconfirmed = true;
      publish({ error: err.code === 'superagent/409' ? 'memoryConflict' : 'memorySaveFailed', errorDetail: '', errorDetailKey: '' });
      return false;
    }
  }

  function save() {
    if (!state.canSave) return false;
    saving = write(drafts.get(state.mem.path)).finally(() => {
      saving = null;
      publish();
    });
    publish();
    return saving;
  }

  return {
    edit, leave, load, review, save,
    getSnapshot: () => state,
    hasDrafts: () => drafts.size > 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
