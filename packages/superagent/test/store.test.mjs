import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SuperagentStore } from '../src/host/store.js';

function withTempStore(t, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-store-'));
  const dbPath = join(dir, 'superagent.db');
  const store = new SuperagentStore(dbPath, opts);
  t.after(() => {
    try { store.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, dbPath, store };
}

test('store persists tasks, reports, meta, and recovers interrupted tasks across reopen', (t) => {
  const { dbPath, store } = withTempStore(t, { maxConcurrent: 2 });
  store.setMasterSessionId('sess-master-1');

  const task = store.createTask({
    title: '整理周报',
    brief: '汇总本周提交记录与待办进展',
    cwd: '/tmp',
  });
  assert.equal(task.status, 'queued');
  assert.equal(store.dueEffects().length, 1);

  const running = store.markTaskLaunching(task.id, 'sess-worker-1');
  assert.equal(running.status, 'running');
  assert.equal(running.workerSessionId, 'sess-worker-1');

  store.recordReport(task.id, { kind: 'progress', summary: '已读取 git log' });
  assert.equal(store.getTask(task.id).status, 'running');

  store.close();

  const reopened = new SuperagentStore(dbPath);
  t.after(() => reopened.close());

  assert.equal(reopened.getMasterSessionId(), 'sess-master-1');
  assert.equal(reopened.getMaxConcurrent(), 2);

  const recovered = reopened.recoverInterrupted();
  assert.equal(recovered, 1);

  const after = reopened.getTaskWithReports(task.id);
  assert.equal(after.status, 'failed');
  assert.match(after.error, /主机重启/);
  assert.equal(after.reports.length, 2);
  assert.equal(after.reports[1].kind, 'system');
});

test('store validates inputs and enforces blocked/retry/cancel transitions', (t) => {
  const { store } = withTempStore(t);

  assert.throws(() => store.createTask({ title: '', brief: 'x' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: '' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: 'y', cwd: 'relative/path' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: 'y', provider: 'deepseek' }), { status: 400 });

  const task = store.createTask({ title: '测试任务', brief: '执行测试' });
  store.markTaskLaunching(task.id, 'sess-w2');

  // blocked requires humanAction
  assert.throws(() => store.recordReport(task.id, { kind: 'blocked', summary: '需要确认' }), { status: 400 });

  const blocked = store.recordReport(task.id, {
    kind: 'blocked',
    summary: '发现两套方案',
    humanAction: '请确认采用方案 A 还是方案 B？',
  });
  assert.equal(blocked.task.status, 'waiting_human');
  assert.equal(blocked.task.humanAction, '请确认采用方案 A 还是方案 B？');
  assert.equal(store.getStats().attention, 1);

  // Follow-up message resumes running and enqueues deliver_worker
  const resumed = store.queueMessageToWorker(task.id, '采用方案 A');
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.humanAction, '');

  // Complete task
  const done = store.recordReport(task.id, { kind: 'ready', summary: '方案 A 已完成并通过测试' });
  assert.equal(done.task.status, 'done');
  assert.throws(() => store.cancelTask(task.id), { status: 409 });

  // Retry completed task queues launch_worker again
  const retried = store.retryTask(task.id, '顺便补充文档');
  assert.equal(retried.status, 'queued');

  // Cancel queued task
  const cancelled = store.cancelTask(task.id, '不再需要');
  assert.equal(cancelled.status, 'cancelled');
  assert.throws(() => store.recordReport(task.id, { kind: 'ready', summary: 'late' }), { status: 409 });
});

test('effect queue retries with backoff and dead-letters after maxAttempts', (t) => {
  const { store } = withTempStore(t);
  const effId = store.enqueueEffect('relay_main', null, { text: 'hello' });
  assert.equal(store.dueEffects().length, 1);

  store.failEffect(effId, 'network timeout', { maxAttempts: 2 });
  assert.equal(store.dueEffects(Date.now()).length, 0);
  assert.equal(store.dueEffects(Date.now() + 10_000).length, 1);

  store.failEffect(effId, 'still failing', { maxAttempts: 2 });
  assert.equal(store.dueEffects(Date.now() + 1_000_000).length, 0);
});

test('store persists runtime settings and clears finished tasks', (t) => {
  const { store } = withTempStore(t, { maxConcurrent: 3 });

  assert.throws(() => store.updateSettings({ maxConcurrent: 0 }), { status: 400 });
  assert.throws(() => store.updateSettings({ defaultCwd: 'relative/dir' }), { status: 400 });
  assert.throws(() => store.updateSettings({ defaultProvider: 'deepseek' }), { status: 400 });

  const updated = store.updateSettings({
    maxConcurrent: 5,
    maxRuntimeMinutes: 45,
    defaultCwd: '/tmp',
    defaultProvider: 'deepseek',
    defaultModel: 'deepseek-chat',
    workspaces: { corilo: '/tmp' },
    customPrompt: '默认用中文简洁回复。',
    paused: true,
  });
  assert.deepEqual(updated, {
    paused: true,
    maxConcurrent: 5,
    maxRuntimeMinutes: 45,
    defaultCwd: '/tmp',
    defaultProvider: 'deepseek',
    defaultModel: 'deepseek-chat',
    workspaces: { corilo: '/tmp' },
    customPrompt: '默认用中文简洁回复。',
  });

  const t1 = store.createTask({ title: '已完成', brief: 'done', cwd: 'corilo', dedupeKey: 'daily-brief' });
  assert.equal(t1.cwd, '/tmp');
  const dup = store.createTask({ title: '重复', brief: 'dup', dedupeKey: 'daily-brief' });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.id, t1.id);

  store.markTaskLaunching(t1.id, 'w-1');
  store.recordReport(t1.id, {
    kind: 'ready',
    summary: 'ok',
    artifacts: [{ label: '周报', path: '/tmp/weekly.md', kind: 'file' }],
  });
  assert.equal(store.getTask(t1.id).artifacts.length, 1);
  assert.equal(store.getTask(t1.id).artifacts[0].label, '周报');

  // Once t1 is done, same dedupeKey can create a fresh task
  const t2 = store.createTask({ title: '排队中', brief: 'queued', dedupeKey: 'daily-brief', dependsOn: [t1.id] });
  assert.notEqual(t2.id, t1.id);
  assert.deepEqual(t2.dependsOn, [t1.id]);

  // Unknown upstream dependency rejected with 404
  assert.throws(() => store.createTask({ title: 'bad dep', brief: 'x', dependsOn: ['sa-missing'] }), { status: 404 });

  const cleared = store.clearFinishedTasks();
  assert.equal(cleared.count, 1);
  assert.equal(store.listTasks({ status: 'all' }).length, 1);
});

