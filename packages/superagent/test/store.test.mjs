import test from 'node:test';
import assert from 'node:assert/strict';
import { migrate } from '../src/host/migrate.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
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

test('planned restart task recovers as done with relay_main report and leaves non-planned tasks failed', (t) => {
  const { dbPath, store } = withTempStore(t);
  const planned = store.createTask({
    title: '重启服务',
    brief: '执行 dsh-restart',
    cwd: '/tmp',
    expectRestart: true,
  });
  assert.equal(planned.expectRestart, true);
  assert.equal(store.isPlannedRestart(planned.id), true);
  store.markTaskLaunching(planned.id, 'sess-planned');

  const unplanned = store.createTask({
    title: '普通任务',
    brief: '意外中断验证',
    cwd: '/tmp',
  });
  assert.equal(unplanned.expectRestart, false);
  store.markTaskLaunching(unplanned.id, 'sess-unplanned');

  assert.throws(() => store.createTask({ title: 'bad', brief: 'bad', cwd: '/tmp', expectRestart: 'yes' }), { status: 400 });

  store.close();
  const reopened = new SuperagentStore(dbPath);
  t.after(() => reopened.close());

  assert.equal(reopened.recoverInterrupted(), 2);

  const afterPlanned = reopened.getTaskWithReports(planned.id);
  assert.equal(afterPlanned.status, 'done');
  assert.equal(afterPlanned.error, '');
  assert.equal(reopened.isPlannedRestart(planned.id), false);
  assert.equal(afterPlanned.reports.at(-1).kind, 'ready');
  assert.match(afterPlanned.reports.at(-1).summary, /计划内主机重启/);
  const relayEffects = reopened.dueEffects().filter((eff) => eff.kind === 'relay_main' && eff.taskId === planned.id);
  assert.equal(relayEffects.length, 1);
  assert.match(relayEffects[0].payload.qualityNote, /未经 Worker 最终自检/);

  const afterUnplanned = reopened.getTaskWithReports(unplanned.id);
  assert.equal(afterUnplanned.status, 'failed');
  assert.match(afterUnplanned.error, /主机重启/);

  // dismissTask clears only terminal failed tasks with an audit report
  assert.throws(() => reopened.dismissTask(planned.id, 'not failed'), { status: 409 });
  const dismissed = reopened.dismissTask(unplanned.id, '已核实服务正常，忽略历史中断');
  assert.equal(dismissed.status, 'cancelled');
  assert.equal(dismissed.lastSummary, '已核实服务正常，忽略历史中断');
  assert.equal(reopened.getTaskWithReports(unplanned.id).reports.at(-1).kind, 'system');
  assert.throws(() => reopened.dismissTask(unplanned.id, 'already dismissed'), { status: 409 });
});

test('store validates inputs and enforces blocked/decisionOptions/retry/cancel transitions', (t) => {
  const { store } = withTempStore(t);

  assert.throws(() => store.createTask({ title: '', brief: 'x' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: '' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: 'y', cwd: 'relative/path' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: 'y', provider: 'deepseek' }), { status: 400 });
  assert.throws(() => store.createTask({ title: 'x', brief: 'y', role: 'invalid-role' }), { status: 400 });

  const task = store.createTask({ cwd: tmpdir(), title: '测试任务', brief: '执行测试' });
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
    heartbeatMuteValve: false,
    heartbeatHostWatch: false,
    heartbeatPollMinutes: 15,
    maxConcurrent: 1,
    maxRuntimeMinutes: 45,
    defaultCwd: '/tmp',
    defaultProvider: 'deepseek',
    defaultModel: 'deepseek-reasoner',
    researcherProvider: 'deepseek',
    researcherModel: 'deepseek-chat',
    maxTaskTokens: 50000,
    maxDailyTokens: 200000,
    maxTaskTurns: 25,
    memoryPath: '/tmp/sa-mem.md',
    workspaces: { corilo: '/tmp' },
    customPrompt: '默认用中文简洁回复。',
  });

  assert.throws(() => store.updateSettings({ heartbeatMuteValve: 'yes' }), { status: 400 });
  assert.equal(store.updateSettings({ heartbeatMuteValve: true }).heartbeatMuteValve, true);
  assert.equal(store.isHeartbeatMuteValveEnabled(), true);

  assert.throws(() => store.updateSettings({ heartbeatHostWatch: 'yes' }), { status: 400 });
  assert.throws(() => store.updateSettings({ heartbeatPollMinutes: 0 }), { status: 400 });
  assert.throws(() => store.updateSettings({ heartbeatPollMinutes: 1441 }), { status: 400 });
  assert.throws(() => store.updateSettings({ heartbeatPollMinutes: 1.5 }), { status: 400 });
  const hwUpdated = store.updateSettings({ heartbeatHostWatch: true, heartbeatPollMinutes: 30 });
  assert.equal(hwUpdated.heartbeatHostWatch, true);
  assert.equal(hwUpdated.heartbeatPollMinutes, 30);
  assert.equal(store.isHeartbeatHostWatchEnabled(), true);
  assert.equal(store.getHeartbeatPollMinutes(), 30);

  const t1 = store.createTask({
    title: '整理读书笔记',
    brief: '汇总核心观点',
    cwd: 'corilo',
    dedupeKey: 'daily-brief',
  });
  assert.equal(t1.cwd, '/tmp');

  const dup = store.createTask({ title: '重复', brief: 'dup', dedupeKey: 'daily-brief' });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.id, t1.id);

  // Queued task shows concurrency_limit while t1 is running
  store.markTaskLaunching(t1.id, 'w-1');
  const t2 = store.createTask({ cwd: tmpdir(), title: '并行阻塞', brief: 'concurrency' });
  const enriched = store.listTasks({ status: 'all' });
  const t2Enriched = enriched.find((x) => x.id === t2.id);
  assert.equal(t2Enriched.queueReason, 'concurrency_limit');

  // Record usage
  const usageRes = store.recordUsage(t1.id, { inputTokens: 800, outputTokens: 200, turns: 1, steps: 2 });
  assert.equal(usageRes.task.totalTokens, 1000);
  assert.equal(usageRes.task.turns, 1);
  assert.equal(usageRes.today.totalTokens, 1000);

  // Completed tasks do NOT enter the Decision Inbox
  store.recordReport(t1.id, {
    kind: 'ready',
    summary: 'ok',
    artifacts: [{ label: '周报', path: '/tmp/weekly.md', kind: 'file' }],
  });
  assert.equal(store.getDecisionInbox().length, 0);

  // Failed task enters the Decision Inbox
  store.markTaskLaunching(t2.id, 'w-2');
  store.recordReport(t2.id, { kind: 'failed', summary: '超时退出' });
  const inbox = store.getDecisionInbox();
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].id, t2.id);
  assert.equal(store.getStats().inbox, 1);

  // Queued task stays visible ahead of finished history even under tight limit
  const tQueued = store.createTask({ cwd: tmpdir(), title: '排队整理', brief: 'keep visible' });
  const tCancelled = store.createTask({ cwd: tmpdir(), title: '取消项', brief: 'noise' });
  store.cancelTask(tCancelled.id, '不再需要');

  const topTwo = store.listTasks({ status: 'all', limit: 2 }).map((x) => x.id);
  assert.deepEqual(new Set(topTwo), new Set([t2.id, tQueued.id]));

  // Clearing only cancelled tasks keeps completed deliverables intact
  const clearedCancelled = store.clearFinishedTasks({ status: 'cancelled' });
  assert.equal(clearedCancelled.deleted, 1);
  assert.equal(store.getTask(tCancelled.id), null);
  assert.ok(store.getTask(t1.id), 'completed task must survive cancelled-only clear');

  // Default clearFinishedTasks removes remaining done tasks
  const clearedAll = store.clearFinishedTasks();
  assert.equal(clearedAll.deleted, 1);
  assert.equal(store.getTask(t1.id), null);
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

test('store persists and manages ongoing goals (save, list, complete, delete)', (t) => {
  const { store } = withTempStore(t);
  assert.deepEqual(store.listGoals(), []);

  const goal1 = store.saveGoal({ title: '精读《无穷的开始》', note: '读到第 3 章' });
  assert.equal(goal1.title, '精读《无穷的开始》');
  assert.equal(goal1.status, 'active');
  assert.equal(store.listGoals().length, 1);

  const goal2 = store.saveGoal({ title: '整理 Obsidian 笔记体系' });
  assert.equal(store.listGoals().length, 2);

  // Complete goal1
  const completed = store.saveGoal({ id: goal1.id, status: 'done', note: '已读完并完成摘录' });
  assert.equal(completed.status, 'done');
  assert.equal(store.listGoals().length, 1);
  assert.equal(store.listGoals({ includeCompleted: true }).length, 2);

  // Delete goal2
  store.deleteGoal(goal2.id);
  assert.equal(store.listGoals({ includeCompleted: true }).length, 1);

  // Whitespace-only id must be rejected rather than creating a new goal
  assert.throws(() => store.saveGoal({ id: '   ', title: 'Should not create' }), /目标 ID 不能为空/);
  assert.equal(store.listGoals({ includeCompleted: true }).length, 1);

  // Completing goals prunes done history to 30 entries and reactivating respects the 30-active cap
  for (let i = 0; i < 31; i += 1) {
    const g = store.saveGoal({ title: `Batch done ${i}` });
    store.saveGoal({ id: g.id, status: 'done' });
  }
  const doneAfterPrune = store.listGoals({ includeCompleted: true }).filter((g) => g.status === 'done');
  assert.equal(doneAfterPrune.length, 30);

  for (let i = 0; i < 30; i += 1) {
    store.saveGoal({ title: `Active ${i}` });
  }
  assert.throws(() => store.saveGoal({ id: doneAfterPrune[0].id, status: 'active' }), /最多保留 30 项/);
});

test('clearFinishedTasks also deletes associated effects rows', (t) => {
  const { store } = withTempStore(t);
  const active = store.createTask({ cwd: tmpdir(), title: 'Active task', brief: 'keep' });
  const done = store.createTask({ cwd: tmpdir(), title: 'Done task', brief: 'remove' });
  const cancelled = store.createTask({ cwd: tmpdir(), title: 'Cancelled task', brief: 'remove' });
  store.markTaskLaunching(done.id, 'w-done');
  store.recordReport(done.id, { kind: 'ready', summary: 'finished' });
  store.cancelTask(cancelled.id, 'dropped');

  const countEffects = (taskId) => store.db.prepare('SELECT count(*) AS n FROM effects WHERE task_id = ?').get(taskId).n;
  assert.ok(countEffects(cancelled.id) > 0);
  assert.ok(countEffects(done.id) > 0);
  assert.ok(countEffects(active.id) > 0);

  store.clearFinishedTasks({ status: 'cancelled' });
  assert.equal(countEffects(cancelled.id), 0);
  assert.ok(countEffects(done.id) > 0);
  assert.ok(countEffects(active.id) > 0);

  store.clearFinishedTasks();
  assert.equal(countEffects(done.id), 0);
  assert.ok(countEffects(active.id) > 0);
});

test('store reserves a task directory only for a new independent worker', (t) => {
  const { store, dir } = withTempStore(t, { defaultCwd: tmpdir() });
  const tasks = join(dir, 'tasks');
  const args = { title: 'Report', brief: 'Write report.md', dedupeKey: 'one' };
  const first = store.createTask(args, { tasksDir: tasks });
  assert.equal(first.cwd, join(tasks, first.id));
  assert.equal(store.getTask(first.id).cwd, first.cwd);
  store.updateSettings({ defaultCwd: dir });
  const duplicate = store.createTask({ ...args, cwd: join(dir, 'gone') }, { tasksDir: tasks });
  assert.equal(duplicate.deduplicated, true);
  assert.equal(duplicate.cwd, first.cwd);
  const second = store.createTask({ ...args, dedupeKey: 'two' }, { tasksDir: tasks });
  assert.notEqual(second.cwd, first.cwd);
  assert.equal(store.dueEffects().length, 2);
  store.cancelTask(second.id);
  assert.equal(existsSync(tasks), false);
});

test('invalid explicit targets never create a directory, task or effect', (t) => {
  const { store, dir, dbPath } = withTempStore(t);
  const tasks = join(dir, 'tasks');
  const target = join(tasks, 'sa-other');
  mkdirSync(target, { recursive: true });
  symlinkSync(tasks, join(dir, 'linked'), 'dir');
  const missing = join(dir, 'missing');
  store.updateSettings({ workspaces: { unknownDir: missing, reserved: target } });
  for (const cwd of [null, false, '', 'relative', 'unknownDir', missing, dbPath, join(dir, 'linked'),
    join(dir, 'linked', 'sa-other'), tasks, target, 'reserved']) {
    assert.throws(() => store.createTask({ title: 'Probe', brief: 'Check cwd', cwd }, { tasksDir: tasks }), { status: 400 });
  }
  assert.equal(existsSync(missing), false);
  assert.equal(store.getStats().queued, 0);
  assert.equal(store.dueEffects().length, 0);
});
