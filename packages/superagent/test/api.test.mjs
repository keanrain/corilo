import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerSuperagentApi, superagentMethods } from '../src/host/api.js';
import { MAX_MEMORY_BYTES } from '../src/host/memory.js';
import { SuperagentStore } from '../src/host/store.js';
import { SuperagentRuntime } from '../src/host/runtime.js';
import { createMasterTools } from '../src/host/tools.js';

test('memory editor requires a complete read of the same target before creation or replacement', (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'corilo-sa-revision-'));
  const store = new SuperagentStore(':memory:');
  const runtime = new SuperagentRuntime({}, store, { dataRoot });
  t.after(() => {
    runtime.stop();
    store.close();
    rmSync(dataRoot, { recursive: true, force: true });
  });
  const api = superagentMethods(runtime);
  const read = api['memory/read'][1];
  const write = api['memory/write'][1];
  const original = read();
  assert.equal(original.exists, false);
  assert.throws(() => write({ content: 'Unversioned' }), { status: 409 });
  assert.deepEqual(read(), original);
  const saved = write({ content: 'Original', expectedRevision: original.revision });
  assert.equal(read().revision, saved.revision);
  assert.throws(() => write({ content: '' }), { status: 409 });
  assert.throws(() => write({ content: 'Duplicate', expectedRevision: original.revision }), { status: 409 });

  const other = join(dataRoot, 'other.md');
  writeFileSync(other, 'Original');
  store.updateSettings({ memoryPath: other });
  assert.throws(() => write({ content: 'Wrong path', expectedRevision: saved.revision }), { status: 409 });
  const second = read();
  const edited = write({ content: 'Edited', expectedRevision: second.revision });
  runtime.appendMemory({ entry: 'New preference' });
  assert.throws(() => write({ content: 'Stale draft', expectedRevision: edited.revision }), { status: 409 });
  assert.match(readFileSync(other, 'utf8'), /New preference/);

  writeFileSync(other, 'x'.repeat(MAX_MEMORY_BYTES + 1));
  assert.throws(read, { status: 413 });
  assert.throws(() => write({ content: '', expectedRevision: edited.revision }), { status: 413 });
  assert.equal(readFileSync(other).length, MAX_MEMORY_BYTES + 1);
});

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
  const before = (await callRoute('memory/read')).value;
  const rejected = await callRoute('memory/write', { content: 'Unversioned' });
  assert.equal(rejected.error.code, 'superagent/409');
  assert.deepEqual((await callRoute('memory/read')).value, before);
  const memWrite = await callRoute('memory/write', { content: '# Memory\n- item 1\n', expectedRevision: before.revision });
  assert.equal(memWrite.ok, true);
  assert.equal((await callRoute('memory/read')).value.content, '# Memory\n- item 1\n');

  // Dispatch researcher via API
  const created = await callRoute('tasks/dispatch', {
    title: 'API 任务',
    brief: '从面板派发',
    role: 'researcher',
    cwd: repoDir,
  });
  assert.equal(created.ok, true);
  assert.equal(created.value.role, 'researcher');

  // Removed coding/CI routes must no longer be registered
  assert.equal(fakeCtx.connection.fetch.routes.has('/api/corilo-superagent/worktree/diff'), false);
  assert.equal(fakeCtx.connection.fetch.routes.has('/api/corilo-superagent/worktree/merge'), false);
  assert.equal(fakeCtx.connection.fetch.routes.has('/api/corilo-superagent/worktree/cleanup'), false);
  assert.equal(fakeCtx.connection.fetch.routes.has('/api/corilo-superagent/team/status'), false);
  assert.equal(fakeCtx.connection.fetch.routes.has('/api/corilo-superagent/team/toggle'), false);

  // capabilities endpoint works safely even without sessionController
  const caps = await callRoute('capabilities', {});
  assert.equal(caps.ok, true);
  assert.deepEqual(caps.value.models, []);

  // Lightweight /status endpoint returns counts + compact active/waiting/failed task list without reading memory or schedules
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

  // Verify /status orders waiting_human -> failed -> running -> queued and excludes done/cancelled
  const waitingTask = store.createTask({ cwd: repoDir, title: '等待确认', brief: 'b1' });
  store.markTaskLaunching(waitingTask.id, 'w-wait');
  store.recordReport(waitingTask.id, { kind: 'blocked', summary: '暂停等待', humanAction: '请确认下一步' });

  const failedTask = store.createTask({ cwd: repoDir, title: '失败任务', brief: 'b2' });
  store.markTaskLaunching(failedTask.id, 'w-fail');
  store.recordReport(failedTask.id, { kind: 'failed', summary: '脚本执行报错  \n退出码 1' });

  const doneTask = store.createTask({ cwd: repoDir, title: '已完成任务', brief: 'b3' });
  store.markTaskLaunching(doneTask.id, 'w-done');
  store.recordReport(doneTask.id, { kind: 'ready', summary: '已完成' });

  const cancelledTask = store.createTask({ cwd: repoDir, title: '已取消任务', brief: 'b5' });
  store.cancelTask(cancelledTask.id, '不再需要');

  const runningTask = store.createTask({ cwd: repoDir, title: '执行中任务', brief: 'b6' });
  store.markTaskLaunching(runningTask.id, 'w-run');

  const fullStatus = await callRoute('status', {});
  assert.equal(fullStatus.ok, true);
  assert.equal(fullStatus.value.inbox, 2);
  const ids = fullStatus.value.tasks.map((item) => item.id);
  assert.deepEqual(ids, [waitingTask.id, failedTask.id, runningTask.id, created.value.id]);
  assert.equal(ids.includes(doneTask.id), false);
  assert.equal(ids.includes(cancelledTask.id), false);

  const failedSummary = fullStatus.value.tasks.find((item) => item.id === failedTask.id);
  assert.equal(failedSummary.summary, '脚本执行报错 退出码 1');
});

test('HTTP API supports goals CRUD and validates master/prompt failures', async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'corilo-sa-api-goals-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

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
    const res = await route.fetch(new Request(`http://localhost/api/corilo-superagent/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    return res.json();
  };

  const savedGoal = await callRoute('goals/save', { title: '测试目标', note: '备注内容' });
  assert.equal(savedGoal.ok, true);
  assert.equal(savedGoal.value.title, '测试目标');
  assert.equal(savedGoal.value.status, 'active');

  const overview = await callRoute('overview', {});
  assert.equal(overview.ok, true);
  assert.equal(overview.value.goals.length, 1);
  assert.equal(overview.value.goals[0].id, savedGoal.value.id);

  const deleted = await callRoute('goals/delete', { id: savedGoal.value.id });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.value.deleted, true);

  const emptyPrompt = await callRoute('master/prompt', { prompt: '' });
  assert.equal(emptyPrompt.ok, false);

  const noCtrlPrompt = await callRoute('master/prompt', { prompt: 'hello' });
  assert.equal(noCtrlPrompt.ok, false);

  const capturedPrompts = [];
  const fakeAgent = { id: 'sess-main', ctx: { tools: { register: () => () => {} }, systemPrompt: { section: () => () => {} } }, session: { header: {} } };
  const mockCtrl = {
    async create() { return { sessionId: 'sess-main' }; },
    async resolveAgent(id) { return id === 'sess-main' ? { agent: fakeAgent } : { error: { code: 'session/not-found' } }; },
    async rename() {},
    async prompt(req) { capturedPrompts.push(req); return { accepted: true }; },
  };
  fakeCtx.get = (name) => (name === 'sessionController' ? mockCtrl : null);
  const okPrompt = await callRoute('master/prompt', { prompt: '  整理今日笔记  ' });
  assert.equal(okPrompt.ok, true);
  assert.equal(okPrompt.value.sessionId, 'sess-main');
  assert.equal(okPrompt.value.created, true);
  assert.equal(capturedPrompts.length, 1);
  assert.equal(capturedPrompts[0].mode, 'queue');
  assert.deepEqual(capturedPrompts[0].content, [{ type: 'text', text: '整理今日笔记' }]);
});

test('dispatch separates Worker folders from Researcher context across API and tool', async t => {
  const root = mkdtempSync(join(tmpdir(), 'corilo-dispatch-'));
  const dataRoot = join(root, 'assistant');
  const workspaceRoot = join(root, 'workspace');
  const project = join(root, 'project');
  const main = join(root, 'main');
  mkdirSync(project);
  mkdirSync(main);
  const master = { id: 'main', session: { header: { cwd: root }, current: main } };
  const caller = { id: 'caller', cwd: root, session: { header: { cwd: root }, current: project } };
  const services = {
    agents: { get: id => id === master.id && master },
    workingDirectory: { get: session => session.current },
    workspaceRegistry: { archivedSessionIds: [] },
  };
  const store = new SuperagentStore(':memory:');
  const runtime = new SuperagentRuntime({ get: key => services[key] }, store, { dataRoot, workspaceRoot });
  t.after(() => {
    runtime.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  store.updateSettings({ paused: true, workspaces: { project }, defaultCwd: root });
  store.setMasterSessionId(master.id);
  const api = superagentMethods(runtime)['tasks/dispatch'][1];
  const tool = createMasterTools(runtime).find(tool => tool.name === 'superagent_dispatch');
  const args = { title: 'New task', brief: 'Inspect files' };
  const read = { ...args, role: 'researcher' };

  for (const dispatch of [api, input => tool.execute(input, { agent: caller })]) {
    const task = await dispatch(args);
    assert.equal(task.cwd, join(dataRoot, 'tasks', task.id));
    assert.equal((await dispatch({ ...args, cwd: 'project' })).cwd, project);
    await assert.rejects(dispatch({ ...args, cwd: join(root, 'unknown') }), { status: 400 });
  }

  assert.equal((await tool.execute(read, { agent: caller })).cwd, project);
  assert.equal((await api(read)).cwd, main);
  services.workspaceRegistry.archivedSessionIds.push(master.id);
  assert.equal((await api(read)).cwd, root);
  const original = await api({ ...read, cwd: project, dedupeKey: 'active' });
  store.updateSettings({ defaultCwd: '' });
  const duplicate = await api({ ...read, dedupeKey: 'active' });
  assert.equal(duplicate.id, original.id);
  assert.equal(duplicate.cwd, project);
  assert.equal(existsSync(workspaceRoot), false);
  assert.equal((await api(read)).cwd, workspaceRoot);
  assert.equal(existsSync(join(dataRoot, 'tasks')), false);
  assert.equal(store.getMasterSessionId(), master.id);
});

test('tasks/dismiss endpoint and superagent_dismiss tool clear only verified failed tasks', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'corilo-sa-dismiss-'));
  const dataRoot = join(root, 'data');
  const workspaceRoot = join(root, 'workspace');
  const store = new SuperagentStore(':memory:');
  const runtime = new SuperagentRuntime({ get: () => undefined }, store, { dataRoot, workspaceRoot });
  t.after(() => {
    runtime.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  store.updateSettings({ paused: true });

  const methods = superagentMethods(runtime);
  const tools = createMasterTools(runtime);
  const dispatchTool = tools.find((item) => item.name === 'superagent_dispatch');
  const dismissTool = tools.find((item) => item.name === 'superagent_dismiss');
  assert.ok(dismissTool, 'superagent_dismiss tool is registered');

  const planned = await dispatchTool.execute({
    title: 'Planned restart',
    brief: 'Run dsh-restart',
    expect_restart: true,
  }, {});
  assert.equal(planned.expectRestart, true);
  assert.equal(store.isPlannedRestart(planned.id), true);

  const apiPlanned = await methods['tasks/dispatch'][1]({
    title: 'API planned restart',
    brief: 'Run dsh-restart',
    expectRestart: true,
  });
  assert.equal(apiPlanned.expectRestart, true);

  const normal = await methods['tasks/dispatch'][1]({
    title: 'Failed task',
    brief: 'Will fail after restart',
  });
  store.markTaskLaunching(normal.id, 'sess-w-fail');
  store.recoverInterrupted();
  assert.equal(store.getTask(normal.id).status, 'failed');

  await assert.rejects(() => methods['tasks/dismiss'][1]({ id: planned.id, reason: 'still queued' }), { status: 409 });

  const dismissed = await dismissTool.execute({ task_id: normal.id, reason: 'verified healthy after restart' }, {});
  assert.equal(dismissed.status, 'cancelled');
  assert.equal(dismissed.lastSummary, 'verified healthy after restart');

  const second = await methods['tasks/dispatch'][1]({ title: 'Failed again', brief: 'fail' });
  store.markTaskLaunching(second.id, 'sess-w-fail-2');
  store.recoverInterrupted();
  const apiDismissed = await methods['tasks/dismiss'][1]({ id: second.id, reason: 'dismissed via API' });
  assert.equal(apiDismissed.status, 'cancelled');
  assert.equal(apiDismissed.lastSummary, 'dismissed via API');
});
