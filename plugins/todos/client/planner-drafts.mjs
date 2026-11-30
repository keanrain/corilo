import { v4 as uuid } from 'uuid';
import { draftKey, hasPlannerDraft } from './planner-present.mjs';

const views = ['today', 'future', 'inbox', 'all', 'calendar', 'reminders'];
const methods = ['tasks/create', 'tasks/update', 'calendar/create', 'calendar/update'];

function isEditor(editor) {
  return editor && ['task', 'event'].includes(editor.kind) &&
    typeof editor.value?.title === 'string' && typeof editor.value.body === 'string' &&
    (editor.item ? typeof editor.item.id === 'string' && Number.isInteger(editor.item.version) : editor.initial);
}

function restore(data) {
  if (!data || !views.includes(data.view)) return {};
  const editor = isEditor(data.editor) ? data.editor : null;
  const drafts = Object.fromEntries(Object.entries(data.drafts ?? {}).filter(([key, draft]) =>
    isEditor(draft) && key === draftKey(draft.kind, draft.item, draft.initial)));
  const pending = methods.includes(data.pending?.method) && typeof data.pending.args?.requestId === 'string'
    ? data.pending : null;
  let notice = editor ? '未保存' : '';
  if (editor?.saveError) notice = '保存失败';
  if (editor?.conflict) notice = '版本冲突，请查看最新记录';
  if (pending) notice = '保存结果未知，请先核对操作';
  return { view: data.view, list: data.list || '', collectionName: data.collectionName || '',
    query: data.query || '', priority: data.priority || '', editor, drafts, pending,
    error: data.error || '', notice };
}

// An open tab keeps its own recovery slot. A fresh browser session can resume
// the newest slot for this library. Fork if another tab has since edited it.
export function createDraftJournal(identity, host = globalThis) {
  const prefix = 'corilo-planner-draft-v1:' + identity + ':';
  const pointer = prefix + 'tab';
  const snapshot = prefix + 'snapshot';
  let slot, previous = null, initial = {};
  try {
    slot = host.sessionStorage.getItem(pointer);
    if (!slot?.startsWith(prefix)) {
      slot = null;
      let newest = 0;
      for (let i = 0; i < host.localStorage.length; i++) {
        const key = host.localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        try {
          const record = JSON.parse(host.localStorage.getItem(key));
          if (record.updated >= newest && views.includes(record.data?.view)) {
            slot = key;
            newest = record.updated;
          }
        } catch { /* Skip unreadable recovery slots. */ }
      }
    }
    slot ||= prefix + uuid();
    host.sessionStorage.setItem(pointer, slot);
    previous = host.sessionStorage.getItem(snapshot) ?? host.localStorage.getItem(slot);
    if (previous) {
      initial = restore(JSON.parse(previous).data);
      host.sessionStorage.setItem(snapshot, previous);
    }
  } catch { /* The in-memory editor also works when browser storage is blocked. */ }

  function save(state) {
    try {
      const editor = hasPlannerDraft(state.editor) || state.pending ? state.editor : null;
      if (!editor && !state.pending && !Object.keys(state.drafts).length) {
        if (previous && host.localStorage.getItem(slot) === previous) host.localStorage.removeItem(slot);
        host.sessionStorage.removeItem(snapshot);
        previous = null;
        return true;
      }
      if (!slot || host.localStorage.getItem(slot) !== previous) slot = prefix + uuid();
      host.sessionStorage.setItem(pointer, slot);
      const { view, list, collectionName, query, priority, drafts, pending, error } = state;
      const record = JSON.stringify({ updated: Date.now(), data: { editor, drafts, pending,
        error: editor || pending ? error : '', view, list, collectionName, query, priority } });
      host.localStorage.setItem(slot, record);
      host.sessionStorage.setItem(snapshot, record);
      previous = record;
      return true;
    } catch { return false; }
  }
  return { initial, save };
}
