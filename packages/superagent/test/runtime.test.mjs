import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import Tools from '@deepseek-ai/dsh-tools';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import * as superagent from '../src/host/index.js';

function createMockSessionController(rootCtx) {
  let seq = 0;
  const sessions = new Map();
  const prompts = [];
  const cancelled = [];

  const controller = {
    prompts,
    cancelled,
    async create(req = {}) {
      const sessionId = req.sessionId || `sess-${++seq}`;
      const agentCtx = new Context();
      await agentCtx.plugin(SystemPrompt);
      await agentCtx.plugin(Tools);
      const agent = { id: sessionId, ctx: agentCtx, cwd: req.cwd || '' };
      sessions.set(sessionId, { agent, title: '', model: null });
      rootCtx.emit('agent/created', { agent });
      return { sessionId };
    },
    async resolveAgent(sessionId) {
      const entry = sessions.get(sessionId);
      if (!entry) return { error: { code: 'session/not-found', message: 'not found' } };
      return { agent: entry.agent };
    },
    async rename({ sessionId, title }) {
      const entry = sessions.get(sessionId);
      if (entry) entry.title = title;
      return { sessionId, title };
    },
    async selectModel({ sessionId, provider, model }) {
      const entry = sessions.get(sessionId);
      if (entry) entry.model = { provider, model };
      return { selected: { provider, model } };
    },
    async prompt(req) {
      prompts.push(req);
      return { accepted: true };
    },
    cancel({ sessionId }) {
      cancelled.push(sessionId);
      return { cancelled: true };
    },
    get(sessionId) {
      return sessions.get(sessionId);
    },
  };
  return controller;
}

test('real Cordis + dsh-tools + dsh-system-prompt orchestration: dispatch, worker report, relay, follow-up, retry, cancel', async (t) => {
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); });
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);

  const sessionController = createMockSessionController(ctx);
  ctx.provide('sessionController');
  ctx.set('sessionController', sessionController);

  const schedules = [
    {
      id: 'sched-morning',
      title: '每日早报',
      prompt: '汇总今日待办和项目状态',
      active: true,
      nextRunAt: '2026-12-09T01:00:00Z',
      target: { sessionId: 'sess-1' },
    },
  ];
  ctx.provide('schedule');
  ctx.set('schedule', {
    async catalog() { return schedules; },
  });

  // Capture HTTP routes registered via connection.fetch
  const routes = new Map();
  ctx.provide('connection');
  ctx.set('connection', {
    fetch: {
      register(def) {
        routes.set(def.path, def);
        return () => routes.delete(def.path);
      },
    },
  });

  await ctx.plugin(superagent, { root: ':memory:', maxConcurrent: 2 });

  assert.ok(routes.has('/api/corilo-superagent/overview'));
  assert.ok(routes.has('/api/corilo-superagent/master/ensure'));

  // 1. Ensure Main Session via API
  const callApi = async (name, body = {}) => {
    const route = routes.get(`/api/corilo-superagent/${name}`);
    const req = new Request(`http://localhost/api/corilo-superagent/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const res = await route.fetch(req);
    return res.json();
  };

  const masterRes = await callApi('master/ensure', { cwd: '/tmp' });
  assert.equal(masterRes.ok, true);
  const masterId = masterRes.value.sessionId;
  assert.equal(masterId, 'sess-1');
  assert.equal(sessionController.get(masterId).title, 'Superagent');

  // Verify Main Session tools & system prompt were decorated via real dsh-tools / dsh-system-prompt
  const masterEntry = sessionController.get(masterId);
  const masterTools = masterEntry.agent.ctx.tools.definitions();
  const masterToolNames = masterTools.map((tool) => tool.name);
  assert.ok(masterToolNames.includes('superagent_dispatch'));
  assert.ok(masterToolNames.includes('superagent_list'));
  assert.ok(masterToolNames.includes('superagent_message'));

  // 2. Dispatch a task using the Main Session tool directly
  const dispatchTool = masterTools.find((tool) => tool.name === 'superagent_dispatch');
  const dispatched = await dispatchTool.execute(
    { title: '调研缓存方案', brief: '对比 Redis 与 SQLite 本地缓存', cwd: '/tmp' },
    { signal: new AbortController().signal },
  );
  assert.equal(dispatched.status, 'queued');

  // Wait briefly for the async effect pump to launch the worker
  await new Promise((r) => setTimeout(r, 30));

  const overview = await callApi('overview', { status: 'all' });
  assert.equal(overview.ok, true);
  assert.equal(overview.value.tasks.length, 1);
  assert.equal(overview.value.schedules.length, 1);
  assert.equal(overview.value.schedules[0].targetsMaster, true);

  const workerTask = overview.value.tasks[0];
  assert.equal(workerTask.status, 'running');
  assert.ok(workerTask.workerSessionId);
  assert.equal(sessionController.get(workerTask.workerSessionId).title, '[Task] 调研缓存方案');

  // Initial prompt delivered to worker
  const launchPrompt = sessionController.prompts.find((p) => p.sessionId === workerTask.workerSessionId);
  assert.ok(launchPrompt);
  assert.match(launchPrompt.content[0].text, /对比 Redis 与 SQLite/);

  // 3. Worker calls superagent_report(blocked) -> relays to Main Session
  const workerEntry = sessionController.get(workerTask.workerSessionId);
  const workerTools = workerEntry.agent.ctx.tools.definitions();
  const reportTool = workerTools.find((tool) => tool.name === 'superagent_report');
  assert.ok(reportTool);

  await reportTool.execute(
    { status: 'blocked', summary: '已对比完成', human_action: '是否需要支持多进程共享缓存？' },
    { signal: new AbortController().signal },
  );
  await new Promise((r) => setTimeout(r, 30));

  const relayToMaster = sessionController.prompts.find((p) => p.sessionId === masterId);
  assert.ok(relayToMaster);
  assert.match(relayToMaster.content[0].text, /是否需要支持多进程共享缓存/);

  // 4. Main Session forwards human decision via superagent_message -> wakes Worker
  const msgTool = masterTools.find((tool) => tool.name === 'superagent_message');
  await msgTool.execute(
    { task_id: workerTask.id, message: '单进程即可，优先 SQLite' },
    { signal: new AbortController().signal },
  );
  await new Promise((r) => setTimeout(r, 30));

  const workerPrompts = sessionController.prompts.filter((p) => p.sessionId === workerTask.workerSessionId);
  assert.equal(workerPrompts.length, 2);
  assert.match(workerPrompts[1].content[0].text, /单进程即可，优先 SQLite/);

  // 5. Worker reports ready -> task marked done and relayed to Main Session
  await reportTool.execute(
    { status: 'ready', summary: '已输出 SQLite 缓存方案文档' },
    { signal: new AbortController().signal },
  );
  await new Promise((r) => setTimeout(r, 30));

  const detail = await callApi('tasks/read', { id: workerTask.id });
  assert.equal(detail.value.status, 'done');
  assert.equal(detail.value.reports.length, 2);

  // 6. Pause prevents new worker launch until resumed
  await callApi('pause', { paused: true });
  const t2 = await callApi('tasks/dispatch', { title: '暂停测试', brief: '等待恢复' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await callApi('tasks/read', { id: t2.value.id })).value.status, 'queued');

  await callApi('pause', { paused: false });
  await new Promise((r) => setTimeout(r, 30));
  const t2Running = (await callApi('tasks/read', { id: t2.value.id })).value;
  assert.equal(t2Running.status, 'running');

  // 7. Cancel running task cancels its worker session
  await callApi('tasks/cancel', { id: t2.value.id, reason: '手动中止' });
  assert.ok(sessionController.cancelled.includes(t2Running.workerSessionId));
});

test('v0.2 orchestration: depends_on chaining, silent-idle nudge/escalation, transient error retry, and git worktree isolation', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, rmSync, writeFileSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  const tempDir = mkdtempSync(join(tmpdir(), 'corilo-sa-v2-'));
  const repoDir = join(tempDir, 'repo');
  const wtDir = join(tempDir, 'worktrees');
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  execFileSync('git', ['init', repoDir], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test']);
  writeFileSync(join(repoDir, 'README.md'), '# demo\n');
  execFileSync('git', ['-C', repoDir, 'add', '.']);
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });

  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); });
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);

  const sessionController = createMockSessionController(ctx);
  ctx.provide('sessionController');
  ctx.set('sessionController', sessionController);

  const store = new superagent.SuperagentStore(':memory:', { maxConcurrent: 4, defaultCwd: repoDir });
  const runtime = new superagent.SuperagentRuntime(ctx, store, {
    defaultCwd: repoDir,
    worktreeBaseDir: wtDir,
    pollIntervalMs: 60_000,
    transientRetryDelayBaseMs: 5,
  });
  t.after(() => { runtime.stop(); store.close(); });
  ctx.on('agent/created', ({ agent }) => runtime.decorateAgent(agent));
  ctx.on('session/event', (session, event) => runtime.handleSessionEvent(session, event));
  runtime.start();

  const { sessionId: masterId } = await runtime.ensureMasterSession({ cwd: repoDir });

  // 1. Dependency chain: A (with isolateWorktree) -> B (dependsOn: [A])
  const taskA = await runtime.dispatchTask({
    title: '阶段 A：调研与原型',
    brief: '在隔离分支完成原型',
    cwd: repoDir,
    isolateWorktree: true,
  });
  const taskB = await runtime.dispatchTask({
    title: '阶段 B：补齐测试',
    brief: '基于阶段 A 产物补齐测试',
    cwd: repoDir,
    dependsOn: [taskA.id],
  });
  await new Promise((r) => setTimeout(r, 80));

  const aRunning = store.getTask(taskA.id);
  assert.equal(aRunning.status, 'running');
  assert.ok(aRunning.worktreePath && existsSync(aRunning.worktreePath));
  assert.equal(aRunning.worktreeBranch, `superagent/${taskA.id}`);
  // Task B must still be queued waiting for A
  assert.equal(store.getTask(taskB.id).status, 'queued');

  // Complete A with an artifact -> B should automatically launch with A's summary & artifact!
  await runtime.handleWorkerReport(taskA.id, {
    kind: 'ready',
    summary: '原型已完成',
    artifacts: [{ label: '原型文档', path: '/tmp/proto.md', kind: 'file' }],
  });
  await new Promise((r) => setTimeout(r, 60));

  const bRunning = store.getTask(taskB.id);
  assert.equal(bRunning.status, 'running');
  const bPrompt = sessionController.prompts.find((p) => p.sessionId === bRunning.workerSessionId);
  assert.ok(bPrompt);
  assert.match(bPrompt.content[0].text, /原型已完成/);
  assert.match(bPrompt.content[0].text, /\/tmp\/proto\.md/);

  // 2. Transient error auto-retry on B (HTTP 429)
  ctx.emit('session/event', { id: bRunning.workerSessionId }, { type: 'turn/end', error: 'HTTP 429 rate limit exceeded' });
  await new Promise((r) => setTimeout(r, 40));
  await runtime.pumpEffects();
  assert.equal(store.getTask(taskB.id).status, 'running');
  assert.equal(store.getTask(taskB.id).transientRetries, 1);

  // 3. Silent-idle nudge once, then auto-escalate to waiting_human
  ctx.emit('session/event', { id: bRunning.workerSessionId }, { type: 'turn/start' });
  ctx.emit('session/event', { id: bRunning.workerSessionId }, { type: 'turn/end' });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(store.getTask(taskB.id).status, 'running');
  assert.equal(store.getTask(taskB.id).idleNudges, 1);

  ctx.emit('session/event', { id: bRunning.workerSessionId }, { type: 'turn/start' });
  ctx.emit('session/event', { id: bRunning.workerSessionId }, { type: 'turn/end' });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(store.getTask(taskB.id).status, 'waiting_human');

  // 4. Timeout watchdog escalates running task and cancels worker
  const taskC = await runtime.dispatchTask({ title: '超时任务', brief: '模拟卡住', cwd: repoDir });
  await new Promise((r) => setTimeout(r, 50));
  const cRunning = store.getTask(taskC.id);
  assert.equal(cRunning.status, 'running');
  const timedOutCount = runtime.checkTimeouts(Date.now() + 120 * 60_000);
  assert.equal(timedOutCount, 1);
  assert.equal(store.getTask(taskC.id).status, 'waiting_human');
  assert.ok(sessionController.cancelled.includes(cRunning.workerSessionId));

  // Verify relays reached master session
  assert.ok(sessionController.prompts.some((p) => p.sessionId === masterId && p.content[0].text.includes('原型文档')));
});

