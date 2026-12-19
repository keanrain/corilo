import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerSuperagentApi } from '../src/host/api.js';
import { SuperagentStore } from '../src/host/store.js';
import { SuperagentRuntime } from '../src/host/runtime.js';

test('HTTP API rejects non-JSON, malformed JSON, unknown fields, and exposes v0.3 routes', async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'corilo-sa-api-'));
  const repoDir = join(tempDir, 'repo');
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  execFileSync('git', ['init', '-b', 'main', repoDir], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test']);
  writeFileSync(join(repoDir, 'index.txt'), 'init\n');
  execFileSync('git', ['-C', repoDir, 'add', '.']);
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });

  const store = new SuperagentStore(join(tempDir, 'sa.db'));
  const fakeCtx = {
    get: () => null,
    effect: (fn) => fn(),
    connection: {
      fetch: {
        routes: new Map(),
        register(def) {
          this.routes.set(def.path, def);
          return () => this.routes.delete(def.path);
        },
      },
    },
  };
  const runtime = new SuperagentRuntime(fakeCtx, store, { dataRoot: tempDir, pollIntervalMs: 60_000 });
  t.after(() => {
    runtime.stop();
    store.close();
  });

  registerSuperagentApi(fakeCtx, runtime);
  const callRoute = async (name, body = {}) => {
    const route = fakeCtx.connection.fetch.routes.get(`/api/corilo-superagent/${name}`);
    assert.ok(route, `route ${name} must exist`);
    const res = await route.fetch(new Request(`http://localhost/api/corilo-superagent/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    return res.json();
  };

  const overviewRoute = fakeCtx.connection.fetch.routes.get('/api/corilo-superagent/overview');
  // 415 on non-JSON content-type
  const r415 = await overviewRoute.fetch(new Request('http://localhost/api/corilo-superagent/overview', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: '{}',
  }));
  assert.equal(r415.status, 415);

  // 400 on invalid JSON
  const r400 = await overviewRoute.fetch(new Request('http://localhost/api/corilo-superagent/overview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{bad',
  }));
  assert.equal(r400.status, 400);

  // Unknown field rejected cleanly
  const badField = await callRoute('overview', { nope: 1 });
  assert.equal(badField.ok, false);
  assert.match(badField.error.message, /未知参数/);

  // pause requires boolean
  const badPause = await callRoute('pause', { paused: 'yes' });
  assert.equal(badPause.ok, false);

  // Memory round-trip via API
  const memWrite = await callRoute('memory/write', { content: '# Memory\n- item 1\n' });
  assert.equal(memWrite.ok, true);
  assert.equal((await callRoute('memory/read')).value.content, '# Memory\n- item 1\n');

  // Dispatch researcher via API
  const created = await callRoute('tasks/dispatch', {
    title: 'API 任务',
    brief: '从面板派发',
    role: 'researcher',
    cwd: repoDir,
    autoReview: false,
  });
  assert.equal(created.ok, true);
  assert.equal(created.value.role, 'researcher');

  // Worktree diff/merge/cleanup routes exist and reject non-worktree tasks cleanly
  const noDiff = await callRoute('worktree/diff', { id: created.value.id });
  assert.equal(noDiff.ok, false);

  // capabilities endpoint works safely even without sessionController
  const caps = await callRoute('capabilities', {});
  assert.equal(caps.ok, true);
  assert.deepEqual(caps.value.models, []);

  // Lightweight /status endpoint returns counts + compact active/waiting task list without reading memory or schedules
  let readMemoryCalled = false;
  let listSchedulesCalled = false;
  const origReadMemory = runtime.readMemory.bind(runtime);
  const origListSchedules = runtime.listSchedules.bind(runtime);
  runtime.readMemory = () => { readMemoryCalled = true; return origReadMemory(); };
  runtime.listSchedules = () => { listSchedulesCalled = true; return origListSchedules(); };

  const statusRes = await callRoute('status', {});
  assert.equal(statusRes.ok, true);
  assert.equal(readMemoryCalled, false, '/status must not read memory.md');
  assert.equal(listSchedulesCalled, false, '/status must not call listSchedules()');
  assert.equal(statusRes.value.active, 1);
  assert.equal(statusRes.value.queued, 1);
  assert.equal(statusRes.value.running, 0);
  assert.equal(statusRes.value.waitingHuman, 0);
  assert.equal(statusRes.value.inbox, 0);
  assert.equal(statusRes.value.paused, false);
  assert.equal(statusRes.value.tasks.length, 1);
  assert.equal(statusRes.value.tasks[0].id, created.value.id);
  assert.equal(statusRes.value.tasks[0].title, 'API 任务');
  assert.equal(statusRes.value.tasks[0].status, 'queued');
  assert.equal(statusRes.value.tasks[0].role, 'researcher');
  assert.equal('brief' in statusRes.value.tasks[0], false, '/status task entries should stay compact');

  // Verify /status covers the full decision inbox (failed + unmerged worktrees) and omits cancelled / merged done tasks
  const waitingTask = store.createTask({ title: '等待确认', brief: 'b1' });
  store.markTaskLaunching(waitingTask.id, 'w-wait');
  store.recordReport(waitingTask.id, { kind: 'blocked', summary: '暂停等待', humanAction: '请确认下一步' });

  const failedTask = store.createTask({ title: '失败任务', brief: 'b2' });
  store.markTaskLaunching(failedTask.id, 'w-fail');
  store.recordReport(failedTask.id, { kind: 'failed', summary: '脚本执行报错  \n退出码 1' });

  const unmergedTask = store.createTask({ title: '待合并分支', brief: 'b3', isolateWorktree: true });
  store.markTaskLaunching(unmergedTask.id, 'w-wt', { worktreePath: '/tmp/wt-unmerged', worktreeBranch: 'sa/unmerged' });
  store.recordReport(unmergedTask.id, { kind: 'ready', summary: '改动已就绪' });

  const mergedTask = store.createTask({ title: '已合并分支', brief: 'b4', isolateWorktree: true });
  store.markTaskLaunching(mergedTask.id, 'w-merged', { worktreePath: '/tmp/wt-merged', worktreeBranch: 'sa/merged' });
  store.recordReport(mergedTask.id, { kind: 'ready', summary: '已合并完成' });
  store.markWorktreeMerged(mergedTask.id);

  const cancelledTask = store.createTask({ title: '已取消任务', brief: 'b5' });
  store.cancelTask(cancelledTask.id, '不再需要');

  const runningTask = store.createTask({ title: '执行中任务', brief: 'b6' });
  store.markTaskLaunching(runningTask.id, 'w-run');

  const fullStatus = await callRoute('status', {});
  assert.equal(fullStatus.ok, true);
  assert.equal(fullStatus.value.inbox, 3);
  const ids = fullStatus.value.tasks.map((item) => item.id);
  assert.equal(ids[0], waitingTask.id, 'waiting_human must come first');
  assert.ok(ids.slice(1, 3).includes(failedTask.id), 'failed task must rank after waiting_human and before running/queued');
  assert.ok(ids.slice(1, 3).includes(unmergedTask.id), 'unmerged worktree must rank after waiting_human and before running/queued');
  assert.equal(ids[3], runningTask.id, 'running task must precede queued');
  assert.equal(ids[4], created.value.id, 'queued task must come last');
  assert.equal(ids.includes(mergedTask.id), false, 'merged worktree task must be excluded');
  assert.equal(ids.includes(cancelledTask.id), false, 'cancelled task must be excluded');

  const failedSummary = fullStatus.value.tasks.find((item) => item.id === failedTask.id);
  assert.equal(failedSummary.summary, '脚本执行报错 退出码 1');
  const unmergedSummary = fullStatus.value.tasks.find((item) => item.id === unmergedTask.id);
  assert.equal(unmergedSummary.summary, '改动已就绪');
});
