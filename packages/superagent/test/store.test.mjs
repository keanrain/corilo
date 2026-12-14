import test from 'node:test';
import assert from 'node:assert/strict';
import { migrate } from '../src/host/migrate.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
  assert.equal(task.role, 'worker');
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

test('store validates inputs and enforces blocked/decisionOptions/retry/cancel transitions', (t) => {
  const { store } = withTempStore(t);

  assert.throws(() => store.createTask({ title: '', brief: 'x' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: '' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: 'y', cwd: 'relative/path' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: 'y', provider: 'deepseek' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: 'y', role: 'invalid-role' }), { status: 400 });

  const task = store.createTask({ title: '测试任务', brief: '执行测试' });
  store.markTaskLaunching(task.id, 'sess-w2');

  // blocked requires humanAction
  assert.throws(() => store.recordReport(task.id, { kind: 'blocked', summary: '需要确认' }), { status: 400 });

  const blocked = store.recordReport(task.id, {
    kind: 'blocked',
    summary: '发现两套方案',
    humanAction: '请确认采用方案 A 还是方案 B？',
    options: ['采用方案 A', '采用方案 B', '采用方案 A'],
  });
  assert.equal(blocked.task.status, 'waiting_human');
  assert.equal(blocked.task.humanAction, '请确认采用方案 A 还是方案 B？');
  assert.deepEqual(blocked.task.decisionOptions, ['采用方案 A', '采用方案 B']);
  assert.equal(store.getStats().attention, 1);

  // Follow-up message resumes running, clears decisionOptions, and enqueues deliver_worker
  const resumed = store.queueMessageToWorker(task.id, '采用方案 A');
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.humanAction, '');
  assert.deepEqual(resumed.decisionOptions, []);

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

test('store persists v0.3 settings, usage ledger, queue state enrichment, and decision inbox', (t) => {
  const { store } = withTempStore(t, { maxConcurrent: 1 });

  assert.throws(() => store.updateSettings({ maxConcurrent: 0 }), { status: 400 });
  assert.throws(() => store.updateSettings({ defaultCwd: 'relative/dir' }), { status: 400 });
  assert.throws(() => store.updateSettings({ defaultProvider: 'deepseek' }), { status: 400 });
  assert.throws(() => store.updateSettings({ researcherProvider: 'deepseek' }), { status: 400 });
  assert.throws(() => store.updateSettings({ memoryPath: '/tmp/not-md.txt' }), { status: 400 });

  const updated = store.updateSettings({
    maxConcurrent: 1,
    maxRuntimeMinutes: 45,
    maxTaskTokens: 50000,
    maxDailyTokens: 200000,
    maxTaskTurns: 25,
    autoReview: true,
    defaultCwd: '/tmp',
    defaultProvider: 'deepseek',
    defaultModel: 'deepseek-reasoner',
    researcherProvider: 'deepseek',
    researcherModel: 'deepseek-chat',
    memoryPath: '/tmp/sa-mem.md',
    workspaces: { corilo: '/tmp' },
    customPrompt: '默认用中文简洁回复。',
    paused: false,
  });

  assert.deepEqual(updated, {
    paused: false,
    maxConcurrent: 1,
    maxRuntimeMinutes: 45,
    defaultCwd: '/tmp',
    defaultProvider: 'deepseek',
    defaultModel: 'deepseek-reasoner',
    researcherProvider: 'deepseek',
    researcherModel: 'deepseek-chat',
    autoReview: true,
    maxTaskTokens: 50000,
    maxDailyTokens: 200000,
    maxTaskTurns: 25,
    memoryPath: '/tmp/sa-mem.md',
    workspaces: { corilo: '/tmp' },
    customPrompt: '默认用中文简洁回复。',
  });

  // Auto-review inherits true when isolateWorktree=true
  const t1 = store.createTask({
    title: '功能实现',
    brief: '实现并测试',
    cwd: 'corilo',
    isolateWorktree: true,
    dedupeKey: 'daily-brief',
  });
  assert.equal(t1.cwd, '/tmp');
  assert.equal(t1.reviewEnabled, true);

  const dup = store.createTask({ title: '重复', brief: 'dup', dedupeKey: 'daily-brief' });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.id, t1.id);

  // Downstream depends_on task shows waiting_deps while t1 is running
  store.markTaskLaunching(t1.id, 'w-1', { worktreePath: '/tmp/wt-1', worktreeBranch: 'superagent/t1' });
  const t2 = store.createTask({ title: '下游任务', brief: 'wait', dependsOn: [t1.id] });
  const t3 = store.createTask({ title: '并行阻塞', brief: 'concurrency' });

  const enriched = store.listTasks({ status: 'all' });
  const t2Enriched = enriched.find((x) => x.id === t2.id);
  const t3Enriched = enriched.find((x) => x.id === t3.id);
  assert.equal(t2Enriched.queueReason, 'waiting_deps');
  assert.equal(t2Enriched.waitingDeps.length, 1);
  assert.equal(t3Enriched.queueReason, 'concurrency_limit');

  // Record usage
  const usageRes = store.recordUsage(t1.id, { inputTokens: 800, outputTokens: 200, turns: 1, steps: 2 });
  assert.equal(usageRes.task.totalTokens, 1000);
  assert.equal(usageRes.task.turns, 1);
  assert.equal(usageRes.today.totalTokens, 1000);

  // Done unmerged worktree appears in Decision Inbox
  store.recordReport(t1.id, {
    kind: 'ready',
    summary: 'ok',
    artifacts: [{ label: '周报', path: '/tmp/weekly.md', kind: 'file' }],
  });
  const inbox = store.getDecisionInbox();
  assert.ok(inbox.some((item) => item.id === t1.id));
  assert.equal(store.getStats().unmergedWorktrees, 1);

  // Marking merged clears it from worktree inbox
  store.markWorktreeMerged(t1.id);
  assert.equal(store.getStats().unmergedWorktrees, 0);
});

test('startup rejects older schemas unchanged and offline migration publishes a separate copy', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-migrate-'));
  const dbPath = join(dir, 'legacy.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      brief TEXT NOT NULL,
      cwd TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      worker_session_id TEXT,
      provider TEXT,
      model TEXT,
      last_summary TEXT NOT NULL DEFAULT '',
      human_action TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );
    CREATE TABLE reports (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      summary TEXT NOT NULL,
      human_action TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE effects (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      task_id TEXT,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL,
      last_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO tasks (id, title, brief, status, created_at, updated_at)
    VALUES ('sa-legacy1', '历史任务', 'v0.1 记录', 'done', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
  `);
  legacy.close();
  const original = readFileSync(dbPath);
  assert.throws(() => new SuperagentStore(dbPath), /offline migration/);
  assert.deepEqual(readFileSync(dbPath), original);
  const preview = migrate(dbPath);
  assert.equal(preview.applied, false);
  assert.equal(preview.counts.tasks, 1);
  const target = join(dir, 'new.db');
  assert.equal(migrate(dbPath, target).applied, true);
  const output = readFileSync(target);
  assert.throws(() => migrate(dbPath, target), { code: 'EEXIST' });
  assert.deepEqual(readFileSync(target), output);
  assert.deepEqual(readFileSync(dbPath), original);

  const store = new SuperagentStore(target);
  t.after(() => store.close());
  const old = store.getTask('sa-legacy1');
  assert.equal(old.title, '历史任务');
  assert.equal(old.role, 'worker');
  assert.equal(old.totalTokens, 0);
  assert.deepEqual(old.decisionOptions, []);
});
