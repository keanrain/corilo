import test from 'node:test';
import assert from 'node:assert/strict';
import { createDraftJournal } from '../client/planner-drafts.mjs';

function storage() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key: index => [...entries.keys()][index],
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
}
const clean = { view: 'inbox', editor: null, pending: null, drafts: {} };
const draft = body => ({ kind: 'task', item: null, initial: { title: '', body: '' },
  value: { title: 'Review', body }, ui: { expanded: true } });

test('reload restores the active draft, editor UI and exact unconfirmed request only for its library', () => {
  const host = { localStorage: storage(), sessionStorage: storage() };
  const editor = draft('one\n\ntwo');
  const pending = { method: 'tasks/create', args: { requestId: 'original', value: editor.value }, snapshot: editor.value };
  const journal = createDraftJournal('one', host);
  assert.equal(journal.save({ ...clean, editor, pending }), true);
  const recovered = createDraftJournal('one', host).initial;
  assert.deepEqual(recovered.editor, editor);
  assert.deepEqual(recovered.pending, pending);
  assert.equal(recovered.notice, '保存结果未知，请先核对操作');
  assert.deepEqual(createDraftJournal('two', host).initial, {});
  assert.equal(journal.save(clean), true);
  assert.deepEqual(createDraftJournal('one', host).initial, {});
});

test('closed drafts survive a browser restart and separate tabs do not overwrite a newer draft', () => {
  const localStorage = storage();
  const host = { localStorage, sessionStorage: storage() };
  const first = createDraftJournal('one', host);
  first.save({ ...clean, drafts: { 'task:new': draft('before closing') } });
  const otherHost = { localStorage, sessionStorage: storage() };
  const reopened = createDraftJournal('one', otherHost);
  assert.equal(reopened.initial.drafts['task:new'].value.body, 'before closing');
  first.save({ ...clean, editor: draft('first tab') });
  reopened.save({ ...clean, editor: draft('second tab') });
  assert.equal(createDraftJournal('one', host).initial.editor.value.body, 'first tab');
  reopened.save(clean);
  assert.equal(createDraftJournal('one', host).initial.editor.value.body, 'first tab');
});

test('unavailable browser storage reports an unsaved recovery copy', () => {
  const host = { get localStorage() { throw Error('disabled'); }, get sessionStorage() { throw Error('disabled'); } };
  assert.equal(createDraftJournal('one', host).save({ ...clean, editor: draft('keep me') }), false);
});

test('discarding a recovered copy leaves the original tab draft available on reload', () => {
  const localStorage = storage();
  const first = { localStorage, sessionStorage: storage() };
  const second = { localStorage, sessionStorage: storage() };
  const editor = draft('still editing');
  createDraftJournal('one', first).save({ ...clean, editor });
  const recovered = createDraftJournal('one', second);
  assert.deepEqual(recovered.initial.editor, editor);
  recovered.save(clean);
  assert.deepEqual(createDraftJournal('one', first).initial.editor, editor);
  assert.deepEqual(createDraftJournal('one', second).initial, {});
});
