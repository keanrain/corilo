import test from 'node:test';
import assert from 'node:assert/strict';
import { isCancelDecision, decisionLabel } from '../src/decision.js';
import { artifactTarget } from '../src/client/artifact.js';
import { setClientLocale, userError } from '../src/client/api.js';
import { pollDelay } from '../src/client/status-store.js';
import { createMemoryEditor } from '../src/client/memory-editor.js';
import { openInRightSidebar } from '../src/client/sidebar-navigation.js';
import en from '../locale/en.json' with { type: 'json' };
import zh from '../locale/zh.json' with { type: 'json' };

test('static decisions and failures use idle polling even with a populated inbox', () => {
  assert.equal(pollDelay(0), 15_000);
  assert.equal(pollDelay(undefined), 15_000);
  assert.equal(pollDelay(2), 5_000);
});

test('sidebar waits for selection and store adoption, cancels on departure, and falls back once', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = ms => t.mock.timers.tick(ms);
  let session;
  const listeners = new Set();
  const mounted = {
    getSnapshot: () => session,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  function select(next) {
    session = next;
    for (const listener of listeners) listener();
  }
  const events = [];
  let adopted = false;
  const navigate = () => openInRightSidebar({ mounted }, 'parent', () => {
    if (!adopted) throw new Error('Sidebar store is not ready');
    events.push(session);
  }, () => events.push('fallback'));

  navigate();
  tick(250);
  select('parent');
  tick(80);
  adopted = true;
  tick(80);
  assert.deepEqual(events, ['parent']);
  assert.equal(listeners.size, 0);

  navigate();
  select('other');
  tick(1000);
  assert.deepEqual(events, ['parent']);
  const cancel = navigate();
  cancel();
  select('parent');
  tick(1000);
  assert.deepEqual(events, ['parent']);

  select(undefined);
  navigate();
  tick(1000);
  select('parent');
  tick(1000);
  assert.deepEqual(events, ['parent', 'fallback']);
  assert.equal(listeners.size, 0);
});

test('memory drafts stay attached to their path and original revision across re-entry and old reads', async () => {
  let disk = { path: 'a.md', revision: 'a1', exists: true, content: 'same' };
  const requests = [];
  const editor = createMemoryEditor(async (method, args) => {
    requests.push({ method, args });
    return disk;
  });
  await editor.load();
  editor.edit('draft A');
  editor.leave();
  const deferred = Promise.withResolvers();
  disk = deferred.promise;
  const late = editor.load();
  editor.leave();
  disk = { path: 'b.md', revision: 'b1', exists: true, content: 'same' };
  await editor.load();
  assert.equal(editor.getSnapshot().error, 'memoryPathChanged');
  assert.equal(editor.getSnapshot().draft, 'draft A');
  assert.equal(await editor.save(), false);
  await editor.load({ switchTo: 'b.md' });
  editor.edit('draft B');
  assert.deepEqual(editor.getSnapshot().otherDrafts, ['a.md']);
  deferred.resolve({ path: 'a.md', revision: 'a2', content: 'late result' });
  await late;
  assert.equal(editor.getSnapshot().draft, 'draft B');
  await editor.review('a.md');
  assert.equal(editor.getSnapshot().error, 'memoryPathChanged');
  assert.equal(editor.getSnapshot().draft, 'draft A');
  assert.deepEqual(editor.getSnapshot().otherDrafts, ['b.md']);
  disk = { path: 'a.md', revision: 'a2', exists: true, content: 'new' };
  await editor.load();
  assert.equal(editor.getSnapshot().error, 'memoryConflict');
  assert.equal(editor.getSnapshot().mem.revision, 'a1');
  assert.equal(await editor.save(), false);
  assert.ok(requests.every(request => request.method === 'memory/read'));
  await editor.load({ discard: true });
  assert.equal(editor.getSnapshot().draft, 'new');
  assert.deepEqual(editor.getSnapshot().otherDrafts, ['b.md']);
});

test('discard only applies to a complete read of the confirmed path, even for an empty draft', async () => {
  const original = { path: 'a.md', revision: 'a1', content: 'old' };
  let disk = original;
  const editor = createMemoryEditor(async () => disk);
  await editor.load();
  editor.edit('');
  assert.equal(editor.getSnapshot().canSave, true);
  disk = { ...original, truncated: true };
  await editor.load({ discard: true });
  assert.equal(editor.getSnapshot().error, 'memoryReadFailed');
  assert.equal(editor.getSnapshot().canSave, false);
  assert.equal(editor.hasDrafts(), true);
  disk = { ...original, path: 'b.md' };
  await editor.load();
  disk = { ...original, path: 'c.md' };
  await editor.load({ discard: true });
  assert.equal(editor.getSnapshot().targetPath, 'c.md');
  assert.equal(editor.getSnapshot().draft, '');
  assert.equal(await editor.save(), false);
  disk = original;
  await editor.load();
  assert.equal(editor.getSnapshot().canSave, true);
  assert.equal(editor.getSnapshot().draft, '');
});

test('returning during a failed save waits for settlement and verifies any uncertain write on disk', async () => {
  for (const persisted of [true, false]) {
    let disk = { path: 'a.md', revision: 'v1', exists: true, content: 'initial' };
    const response = Promise.withResolvers();
    let reads = 0;
    const editor = createMemoryEditor(async (method, args) => {
      if (method === 'memory/write') {
        assert.deepEqual(args, { content: 'draft', expectedRevision: 'v1' });
        if (persisted) disk = { ...disk, revision: 'v2', content: 'draft' };
        return response.promise;
      }
      reads++;
      return disk;
    });
    await editor.load();
    editor.edit('draft');
    const saving = editor.save();
    editor.leave();
    const returning = editor.load();
    assert.equal(reads, 1);
    assert.equal(editor.getSnapshot().busy, true);
    assert.equal(await editor.save(), false);
    response.reject(new Error('response lost'));
    assert.equal(await saving, false);
    await returning;
    assert.equal(reads, 2);
    assert.equal(editor.getSnapshot().busy, false);
    assert.equal(editor.getSnapshot().draft, 'draft');
    assert.equal(editor.getSnapshot().mem.revision, persisted ? 'v2' : 'v1');
    assert.equal(editor.hasDrafts(), !persisted);
  }
});

test('memory editor keeps error key while surfacing host errorDetail and outdated host hint', async () => {
  const errEditor = createMemoryEditor(async () => {
    const err = new Error('安全限制：记忆文件不能是符号链接');
    err.code = 'superagent/400';
    throw err;
  });
  await errEditor.load();
  assert.equal(errEditor.getSnapshot().error, 'memoryReadFailed');
  assert.equal(errEditor.getSnapshot().errorDetail, '安全限制：记忆文件不能是符号链接');
  assert.equal(errEditor.getSnapshot().errorDetailKey, '');

  const outdatedEditor = createMemoryEditor(async () => ({
    path: '/tmp/memory.md',
    exists: true,
    content: '# old host',
    bytes: 10,
  }));
  await outdatedEditor.load();
  assert.equal(outdatedEditor.getSnapshot().error, 'memoryReadFailed');
  assert.equal(outdatedEditor.getSnapshot().errorDetailKey, 'memoryHostOutdated');
  assert.equal(outdatedEditor.getSnapshot().errorDetail, '');
});

test('localized choices preserve stored options, including legacy cancellation', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const raw of ['取消任务', 'Cancel task', ' CANCEL TASK ']) {
    assert.equal(isCancelDecision(raw), true);
    assert.equal(decisionLabel(raw, k => en[k]), 'Cancel task');
    assert.equal(decisionLabel(raw, k => zh[k]), '取消任务');
  }
  for (const raw of ['继续执行', 'Do not cancel task', 'Cancel', '取消任务吗？']) {
    assert.equal(isCancelDecision(raw), false);
    assert.equal(decisionLabel(raw, k => en[k]), raw);
  }
  setClientLocale('en');
  const conflict = { code: 'superagent/409', message: '任务已改变' };
  assert.match(userError(conflict), /changed/);
  assert.match(userError({message: '不能打开主对话'}, 'master/ensure'), /Main chat/);
  setClientLocale('zh');
  assert.equal(userError(conflict), conflict.message);
  setClientLocale('');
});

test('artifact addresses use the original task workspace and encode individual file names', () => {
  const task = { cwd: '/workspace/a', workerParentSessionId: 'old/main' };
  for (const raw of ['report #1?.md', './report #1?.md', '/workspace/a/report #1?.md']) {
    assert.deepEqual(artifactTarget(raw, task, 'new-main'), {
      sessionId: 'old/main',
      address: 'dsh-resource://file/session/old%2Fmain//workspace/a/report%20%231%3F.md',
    });
  }
  assert.equal(artifactTarget('C:\\work\\notes.txt', { cwd: 'C:\\work' }, 'main').address,
    'dsh-resource://file/session/main/C:/work/notes.txt');
  assert.equal(artifactTarget('https://example.org/doc', task).href, 'https://example.org/doc');
  assert.equal(artifactTarget('notes.md', {}), null);
  for (const path of ['../notes', '/workspace/ab/other', 'a/../secret', 'a\\..\\secret',
    'javascript:alert(1)', 'data:text/plain,hi', 'file:///etc/hosts', '//other/file', 'https://a:b@example.com/']) {
    assert.equal(artifactTarget(path, task), null, path);
  }
});
