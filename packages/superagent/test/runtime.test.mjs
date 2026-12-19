import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Tools from '@deepseek-ai/dsh-tools';
import { ReadonlyArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import * as superagent from '../src/host/index.js';
import { createGitWorktree } from '../src/host/git-ops.js';

function createMockSessionController(rootCtx) {
  let seq = 0;
  const sessions = new Map();
  const prompts = [];
  const cancelled = [];

  const controller = {
    prompts,
    cancelled,
    async modelCatalog() {
      return {
        default: { provider: 'deepseek', model: 'deepseek-reasoner' },
        routableProviders: ['deepseek'],
        groups: [
          {
            id: 'deepseek',
            name: 'DeepSeek',
            models: [
              { id: 'deepseek-chat', name: 'DeepSeek Chat' },
              { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
            ],
          },
        ],
        failures: [],
      };
    },
    async create(req = {}) {
      const sessionId = req.sessionId || `sess-${++seq}`;
      const agentCtx = new Context();
      await agentCtx.plugin(SessionDataService);
      await agentCtx.plugin(SessionProjections);
      await agentCtx.plugin(SystemPrompt);
      await agentCtx.plugin(Tools);
      agentCtx.tools.setRoot(new NativeToolRegistry());
      const agent = {
        id: sessionId,
        ctx: agentCtx,
        cwd: req.cwd || '',
        meta: { agentPreset: req.agentPreset || '' },
      };
      sessions.set(sessionId, { agent, title: '', model: null, agentPreset: req.agentPreset || '' });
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

test('real Cordis orchestration: dispatch, report, decide, memory tools, schedules, and safe master bind', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'corilo-sa-rt-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));

  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  const sessionController = createMockSessionController(ctx);
  ctx.provide('sessionController');
  ctx.set('sessionController', sessionController);

  let attached = [];
  ctx.provide('workspaceRegistry');
  ctx.set('workspaceRegistry', {
    list() { return [{ id: 'ws-1', path: '/tmp', title: 'temp-ws', sessionIds: attached, status: { kind: 'ok' } }]; },
  });

  const schedules = [
    {
      id: 'sched-morning',
      kind: 'daily',
      title: '每日早报',
      prompt: '汇总今日待办和项目状态',
      status: 'active',
      scheduledAt: '2026-12-09T01:00:00Z',
      time: '09:00:00',
      timeZone: 'Asia/Shanghai',
      target: { kind: 'session', sessionId: 'sess-1' },
    },
  ];
  ctx.provide('schedule');
  ctx.set('schedule', {
    async catalog() { return schedules; },
    async create(req) {
      const rec = { id: `sched-${schedules.length + 1}`, ...req, status: 'active', scheduledAt: '2026-12-09T01:00:00Z' };
      schedules.push(rec);
      return rec;
    },
    async edit(req) {
      const item = schedules.find((s) => s.id === req.id);
      if (!item) return { id: req.id, code: 'schedule_not_found' };
      if (req.action === 'delete') {
        schedules.splice(schedules.indexOf(item), 1);
        return { id: req.id, deleted: true };
      }
      if (req.patch?.active === false) item.status = 'paused';
      if (req.patch?.active === true) item.status = 'active';
      return item;
    },
    async run(req) {
      const item = schedules.find((s) => s.id === req.id);
      if (!item) return { id: req.id, code: 'schedule_not_found' };
      item.lastDelivery = { deliveredAt: new Date().toISOString() };
      return item;
    },
  });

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

  await ctx.plugin(superagent, { root: dataDir, maxConcurrent: 2 });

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

  // Capabilities returns DSH models & workspaces
  const caps = await callApi('capabilities');
  assert.equal(caps.ok, true);
  assert.equal(caps.value.models[0].models.length, 2);
  assert.equal(caps.value.workspaces[0].title, 'temp-ws');

  assert.equal((await callApi('overview')).value.masterLocation, null);
  // 1. Ensure Main Session
  const masterRes = await callApi('master/ensure', { cwd: '/tmp' });
  assert.equal(masterRes.ok, true);
  const masterId = masterRes.value.sessionId;
  assert.equal(masterId, 'sess-1');
  // A matching /tmp path is not an attachment.
  assert.deepEqual((await callApi('overview')).value.masterLocation.workspaces, []);
  attached = undefined;
  assert.equal((await callApi('overview')).value.masterLocation.workspaces, null);
  attached = [masterId];
  assert.deepEqual((await callApi('overview')).value.masterLocation.workspaces, ['temp-ws']);

  // Opening a second superagent-coordinator session does NOT hijack bound masterId
  await sessionController.create({ agentPreset: 'superagent-coordinator', cwd: '/tmp' });
  assert.equal((await callApi('overview')).value.masterSessionId, 'sess-1');

  // Master tools include memory tools
  const masterEntry = sessionController.get(masterId);
  const masterTools = masterEntry.agent.ctx.tools.getAll();
  assert.ok(!masterTools.some(tool => tool.name.startsWith('learning_')));
  const memUpdateTool = masterTools.find((tool) => tool.name === 'superagent_memory_update');
  assert.ok(memUpdateTool);
  await memUpdateTool.execute(
    { mode: 'append', section: 'Preferences', content: 'Always verify builds cleanly' },
    { signal: new AbortController().signal },
  );
  const memReadRes = await callApi('memory/read');
  assert.match(memReadRes.value.content, /Always verify builds cleanly/);

  // 2. Dispatch a task -> worker reports blocked with 1-click options -> user decides via tasks/decide
  const dispatchTool = masterTools.find((tool) => tool.name === 'superagent_dispatch');
  const dispatched = await dispatchTool.execute(
    { title: '调研缓存方案', brief: '对比 Redis 与 SQLite', cwd: '/tmp' },
    { signal: new AbortController().signal },
  );
  await new Promise((r) => setTimeout(r, 40));

  const overview = await callApi('overview', { status: 'all' });
  assert.equal(overview.value.schedules[0].nextRunAt, '2026-12-09T01:00:00Z');
  const workerTask = overview.value.tasks.find((task) => task.id === dispatched.id);
  const workerEntry = sessionController.get(workerTask.workerSessionId);
  const reportTool = workerEntry.agent.ctx.tools.getAll().find((tool) => tool.name === 'superagent_report');

  await reportTool.execute(
    {
      status: 'blocked',
      summary: '已对比完成',
      human_action: '是否需要多进程共享？',
      options: ['单进程 SQLite 即可', '必须多进程 Redis'],
    },
    { signal: new AbortController().signal },
  );
  await new Promise((r) => setTimeout(r, 40));

  const decideRes = await callApi('tasks/decide', { id: workerTask.id, choice: '单进程 SQLite 即可', note: '先轻量方案' });
  assert.equal(decideRes.ok, true);
  assert.equal(decideRes.value.status, 'running');
  await new Promise((r) => setTimeout(r, 40));

  const workerPrompts = sessionController.prompts.filter((p) => p.sessionId === workerTask.workerSessionId);
  assert.ok(workerPrompts.some((p) => p.content[0].text.includes('单进程 SQLite 即可')));

  // 3. Playbook creation, run, toggle, and delete
  const pbRes = await callApi('schedules/playbook', { playbookId: 'daily-briefing', timeZone: 'Asia/Shanghai', time: '08:30' });
  assert.equal(pbRes.ok, true);
  const createdSchedId = pbRes.value.id;

  const toggled = await callApi('schedules/toggle', { id: createdSchedId, active: false });
  assert.equal(toggled.value.status, 'paused');

  const ran = await callApi('schedules/run', { id: createdSchedId });
  assert.equal(ran.ok, true);

  const deleted = await callApi('schedules/delete', { id: createdSchedId });
  assert.equal(deleted.value.deleted, true);
});

test('v0.3 orchestration: role routing, Maker-Checker auto-review, real DSH usage tracking, and budget circuit-breaker', async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'corilo-sa-v3-'));
  const repoDir = join(tempDir, 'repo');
  const wtDir = join(tempDir, 'worktrees');
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  execFileSync('git', ['init', '-b', 'main', repoDir], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test']);
  writeFileSync(join(repoDir, 'README.md'), '# demo\n');
  execFileSync('git', ['-C', repoDir, 'add', '.']);
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });

  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  const sessionController = createMockSessionController(ctx);
  ctx.provide('sessionController');
  ctx.set('sessionController', sessionController);

  const store = new superagent.SuperagentStore(':memory:', { maxConcurrent: 4, defaultCwd: repoDir });
  store.updateSettings({
    defaultProvider: 'deepseek',
    defaultModel: 'deepseek-reasoner',
    researcherProvider: 'deepseek',
    researcherModel: 'deepseek-chat',
    autoReview: true,
    maxTaskTokens: 5000,
  });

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

  await runtime.ensureMasterSession({ cwd: repoDir });

  // 1. Researcher role routes to superagent-researcher preset & researcher model
  const resTask = await runtime.dispatchTask({
    title: '代码调研',
    brief: '只读分析架构',
    role: 'researcher',
    cwd: repoDir,
  });
  await t.waitFor(() => assert.ok(sessionController.get(store.getTask(resTask.id).workerSessionId)));
  const resRunning = store.getTask(resTask.id);
  assert.equal(sessionController.get(resRunning.workerSessionId).agentPreset, 'superagent-researcher');
  assert.deepEqual(sessionController.get(resRunning.workerSessionId).model, { provider: 'deepseek', model: 'deepseek-chat' });

  function emitFirstEvent(id, event) {
    const data = new ReadonlyArraySessionData({
      header: { id }, inheritedEventCount: 0, events: [],
    }, ctx.sessionData);
    ctx.emit('session/event', { id, readonlyView: () => data }, { seq: 0, ...event });
  }

  // DSH real assistant/message token event triggers budget circuit-breaker at >= 5000 tokens
  emitFirstEvent(resRunning.workerSessionId, {
    type: 'assistant/message',
    data: { turn: 1, step: 1, usage: { inputTokens: 4200, outputTokens: 900, totalTokens: 5100 } },
  });
  const afterBreaker = store.getTask(resTask.id);
  assert.equal(afterBreaker.totalTokens, 5100);
  assert.equal(afterBreaker.status, 'waiting_human');
  assert.match(afterBreaker.lastSummary, /预算|熔断|Token/);
  assert.ok(sessionController.cancelled.includes(resRunning.workerSessionId));

  // 2. Worker with isolateWorktree + autoReview triggers Maker-Checker Reviewer child task
  const codingTask = await runtime.dispatchTask({
    title: '实现特性',
    brief: '编写并提交改动',
    cwd: repoDir,
    isolateWorktree: true,
  });
  await t.waitFor(() => assert.ok(sessionController.get(store.getTask(codingTask.id).workerSessionId)));
  const codingRunning = store.getTask(codingTask.id);
  assert.equal(sessionController.get(codingRunning.workerSessionId).agentPreset, 'superagent-worker');
  assert.ok(existsSync(codingRunning.worktreePath));

  // Real DSH transient turn/end error shape (event.data.reason.kind === 'error') triggers auto-retry
  emitFirstEvent(codingRunning.workerSessionId, {
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { message: 'HTTP 503 temporarily unavailable' } } },
  });
  await new Promise((r) => setTimeout(r, 40));
  await runtime.pumpEffects();
  assert.equal(store.getTask(codingTask.id).transientRetries, 1);

  // Worker completes -> automatically creates Reviewer child task
  const reportRes = await runtime.handleWorkerReport(codingTask.id, { kind: 'ready', summary: '功能已完成' });
  assert.ok(reportRes.reviewTaskId);
  await t.waitFor(() => assert.ok(sessionController.get(store.getTask(reportRes.reviewTaskId).workerSessionId)));
  const reviewTask = store.getTask(reportRes.reviewTaskId);
  assert.equal(reviewTask.role, 'reviewer');
  assert.equal(reviewTask.parentTaskId, codingTask.id);
  assert.equal(reviewTask.status, 'running');
  assert.equal(sessionController.get(reviewTask.workerSessionId).agentPreset, 'superagent-reviewer');
  assert.equal(store.getTask(codingTask.id).reviewStatus, 'pending');

  // Reviewer approves -> parent reviewStatus becomes 'approved'
  await runtime.handleWorkerReport(reviewTask.id, { kind: 'ready', summary: 'diff 与测试均无问题' });
  assert.equal(store.getTask(codingTask.id).reviewStatus, 'approved');
});

test('DSH registry exposes learning tools only to the authorized bound agent', async (t) => {
  const ctx = new Context();
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const main = { id: 'owner', ctx, session: { id: 'owner' } };
  const other = { id: 'other', ctx, session: { id: 'other' } };
  ctx.provide('agents', { list: () => [main], get: () => main });
  let allowed = true;
  ctx.provide('learningTopics', { allowsCoordinator: async () => allowed });
  const store = new superagent.SuperagentStore(':memory:');
  store.setMasterSessionId(main.id);
  const runtime = new superagent.SuperagentRuntime(ctx, store);
  t.after(async () => { runtime.stop(); store.close(); await ctx.fiber.dispose(); });
  runtime.start();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  const tool = ctx.tools.get('learning_topics_list', main);
  assert.ok(tool);
  assert.equal(ctx.tools.get(tool.name, other), undefined);
  allowed = false;
  runtime.handleSessionEvent(main.session, { type: 'user/message' });
  await settle();
  assert.equal(ctx.tools.get(tool.name, main), undefined);
  await assert.rejects(tool.execute({}, { agent: main, signal: new AbortController().signal }), /已绑定/);
  allowed = true;
  runtime.handleSessionEvent(main.session, { type: 'turn/start' });
  runtime.setMasterSession(other.id);
  await settle();
  assert.equal(ctx.tools.get(tool.name, main), undefined);
});

test('learning is available at step capture and a peer claim blocks the entire turn, including the resume card', async (t) => {
  const ctx = new Context();
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const main = { id: 'main', ctx, session: { id: 'main' } };
  const store = new superagent.SuperagentStore(':memory:');
  const runtime = new superagent.SuperagentRuntime(ctx, store);
  t.after(async () => { runtime.stop(); store.close(); await ctx.fiber.dispose(); });
  let archived = false, owner = false, observedPeer = false;
  const opened = [];
  ctx.provide('agents', { list: () => [main], get: () => main });
  ctx.provide('sessionController', { resolveAgent: async () => ({ agent: main }) });
  ctx.provide('learningTopics', {
    allowsCoordinatorSession: session => session === main.session && !archived,
    allowsCoordinator: async (session, signal, requireUser) =>
      session === main.session && !archived && !observedPeer && (owner || !requireUser),
    open: args => opened.push(args),
  });
  runtime.setMasterSession(main.id);
  runtime.start();
  const signal = new AbortController().signal;
  const resume = superagent.superagentMethods(runtime)['learning/resume'][1];
  const args = { topicId: 'sql', requestId: 'enter', coordinatorSessionId: main.id };
  const turn = () => runtime.handleSessionEvent(main.session, { type: 'turn/start' });
  const list = () => ctx.tools.get('learning_topics_list', main);
  const claim = source => ctx.emit('agent/inbox/claimed', { agent: main, message: { source } });

  // DSH takes the snapshot before committing user/message, without awaiting any checks.
  turn();
  claim({ kind: 'schedule' });
  const tool = list();
  assert.ok(tool);
  const create = ctx.tools.get('learning_topic_create', main);
  await assert.rejects(create.execute({ name: 'SQL', request_id: 'create' }, { agent: main, signal }), { status: 403 });
  await resume(args, signal);
  assert.deepEqual(opened, [{ topicId: 'sql', requestId: 'enter', mode: 'resume', signal }]);

  claim({ kind: 'user', principal: { kind: 'shared' } });
  assert.equal(list(), undefined);
  owner = true;
  claim({ kind: 'user' });
  runtime.handleSessionEvent(main.session, { type: 'user/message', data: { source: { kind: 'user' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(list(), undefined);
  await assert.rejects(tool.execute({}, { agent: main, signal }), { status: 403 });
  await assert.rejects(resume(args, signal), { status: 403 });

  turn();
  claim({ kind: 'user' });
  assert.ok(list());
  observedPeer = true;
  await assert.rejects(resume(args, signal), { status: 403 });
  observedPeer = false;
  archived = true;
  turn();
  assert.equal(list(), undefined);
  await assert.rejects(resume(args, signal), { status: 403 });
  archived = false;
  turn();
  assert.ok(list());
  await assert.rejects(resume({ ...args, coordinatorSessionId: 'other' }, signal), { status: 403 });
  const pending = resume(args, signal);
  await Promise.resolve(); // Rebind during the observed-session check.
  runtime.setMasterSession('other');
  await assert.rejects(pending, { status: 403 });
  assert.equal(list(), undefined);

  const task = store.createTask({ title: 'Worker', brief: 'Worker session' });
  store.markTaskLaunching(task.id, main.id);
  runtime.setMasterSession(main.id);
  assert.equal(list(), undefined);
  await assert.rejects(resume(args, signal), { status: 403 });
  assert.equal(opened.length, 1);
});

test('a managed child with stale coordinator composition selects its role before the first step', async (t) => {
  const ctx = new Context();
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const store = new superagent.SuperagentStore(':memory:');
  const runtime = new superagent.SuperagentRuntime(ctx, store, { researcherPreset: 'custom-reader' });
  t.after(async () => { runtime.stop(); store.close(); await ctx.fiber.dispose(); });
  const task = store.createTask({ title: 'Read', brief: 'Inspect', role: 'researcher' });
  const child = { id: 'child', ctx, session: {
    id: 'child', header: { origin: 'subagent', parentSession: 'main', agentPreset: 'custom-reader' },
  } };
  let mounted = 'superagent-coordinator';
  ctx.provide('agentPresets', {
    composedPreset: () => mounted,
    async select(agent, preset) {
      assert.equal(agent, child);
      await Promise.resolve();
      mounted = preset;
    },
  });
  await runtime.launchNativeWorker(task, child.id, 'main', async () => {
    await runtime.onAgentCreated(child);
    assert.equal(mounted, 'custom-reader');
    assert.ok(ctx.tools.get('superagent_report', child));
    assert.equal(ctx.tools.get('superagent_dispatch', child), undefined);
    assert.equal(store.getMasterSessionId(), null);
    runtime.handleSessionEvent(child.session, { type: 'turn/start' });
    assert.equal(store.getTask(task.id).workerSessionId, child.id);
    runtime.handleSessionEvent(child.session, {
      type: 'turn/end', data: { reason: { kind: 'blocked', message: 'Admission denied' } },
      error: { message: '503' }, // A secondary error must not trigger transient retries.
    });
  });
  assert.equal(store.getTask(task.id).status, 'failed', 'late acceptance must not overwrite an early failure');
  assert.match(store.getTask(task.id).error, /blocked.*Admission denied/);
  assert.equal(runtime.pendingWorkerTasks.size, 0);
  assert.equal(store.dueEffects().some(e => e.kind === 'deliver_worker'), false);
});

test('DSH blocks an archived parent mid-turn, then explicit retry replaces the child under the live coordinator', async (t) => {
  const store = new superagent.SuperagentStore(':memory:');
  const coordinator = id => ({ id, session: { id, header: { agentPreset: 'superagent-coordinator' } } });
  const old = coordinator('old');
  const active = coordinator('active');
  const child = coordinator('child');
  child.session.header.parentSession = old.id;
  child.session.header.origin = 'subagent';
  const live = [old, active, child, { id: 'ordinary' }];
  const archivedSessionIds = [];
  const resolved = [], relays = [], launches = [], messages = [];
  const services = {
    workspaceRegistry: { archivedSessionIds },
    agents: { list: () => live, get: id => live.find(a => a.id === id) },
    sessionController: {
      async resolveAgent(id) {
        resolved.push(id);
        return { agent: services.agents.get(id) };
      },
      async prompt(req) { relays.push(req.sessionId); },
    },
    subagents: {
      getProvider: () => ({ continuable: true }),
      async startActivation(spec) { launches.push(spec); return { childId: spec.childId }; },
      async sendMessage(_, id) { messages.push(id); },
    },
  };
  const runtime = new superagent.SuperagentRuntime({ get: key => services[key] }, store);
  t.after(() => { runtime.stop(); store.close(); });
  runtime.setMasterSession(old.id);
  const task = store.createTask({ title: 'Archive race', brief: 'Probe DSH admission' });
  store.markTaskLaunching(task.id, child.id, { parentSessionId: old.id });
  runtime.handleSessionEvent(child.session, { type: 'turn/start' });
  archivedSessionIds.push(old.id);
  assert.equal(runtime.getLiveMasterAgent(), null);
  assert.equal((await runtime.getOverview()).masterArchived, true);
  assert.equal(store.getMasterSessionId(), old.id, 'listing must not change the binding');
  runtime.handleSessionEvent(child.session, { type: 'turn/end', data: { reason: { kind: 'blocked' } } });
  await t.waitFor(() => assert.ok(!runtime.pumping));
  const failed = runtime.getTaskWithReports(task.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.reports[0].summary, /blocked.*主 Session 已归档.*old/);
  assert.equal(failed.idleNudges + failed.steps + failed.turns + failed.totalTokens, 0);
  assert.equal(store.getMasterSessionId(), active.id);
  assert.equal(runtime.getStatusSummary().masterArchived, false);
  assert.deepEqual(relays, [active.id]);
  assert.deepEqual(launches, []);
  await assert.rejects(runtime.bindMasterSession(old.id), { status: 409 });
  await runtime.retryTask(task.id);
  await t.waitFor(() => assert.ok(!runtime.pumping));
  assert.equal(launches.length, 1);
  assert.equal(launches[0].parent, active);
  const retried = runtime.getTask(task.id);
  assert.notEqual(retried.workerSessionId, child.id);
  assert.equal(retried.workerParentSessionId, active.id);
  assert.equal(retried.status, 'running');
  assert.deepEqual(messages, []);
  assert.ok(!resolved.includes(old.id));
  assert.deepEqual(archivedSessionIds, [old.id]);
});

test('a legacy waiting_human task stays paused until retry and never resumes under an archived ancestor', async (t) => {
  const store = new superagent.SuperagentStore(':memory:');
  const active = { id: 'active', meta: { agentPreset: 'superagent-coordinator' } };
  const headers = {
    nested: { origin: 'subagent', parentSession: 'old' },
    fork: { origin: 'fork', parentSession: 'old' },
  };
  const launches = [];
  const services = {
    workspaceRegistry: { archivedSessionIds: ['old'] },
    sessions: { get: id => ({ header: headers[id] }) },
    agents: { list: () => [active] },
    sessionController: {
      async resolveAgent(id) { assert.equal(id, active.id); return { agent: active }; },
      async prompt() {},
    },
    subagents: {
      getProvider: () => ({ continuable: true }),
      async startActivation(spec) { launches.push(spec); return { childId: spec.childId }; },
      async sendMessage() { assert.fail('must not wake the old worker'); },
    },
  };
  const runtime = new superagent.SuperagentRuntime({ get: key => services[key] }, store);
  t.after(() => { runtime.stop(); store.close(); });
  runtime.setMasterSession('old');
  const task = store.createTask({ title: 'Prior task', brief: 'Check progress first' });
  store.markTaskLaunching(task.id, 'old-child', { parentSessionId: 'nested' });
  store.recordReport(task.id, { kind: 'blocked', summary: 'Missing report', humanAction: 'Continue?' });
  assert.equal(runtime.archivedAncestor('fork'), null);
  assert.deepEqual(await runtime.ensureMasterSession(), { sessionId: active.id, created: false });
  await runtime.pumpEffects();
  assert.equal(store.getTask(task.id).status, 'waiting_human');
  assert.equal(launches.length, 0);
  await runtime.retryTask(task.id, 'Resume after checking progress');
  await t.waitFor(() => assert.ok(!runtime.pumping));
  assert.equal(launches.length, 1);
  assert.equal(launches[0].parent, active);
  assert.match(launches[0].prompt[0].text, /Resume after checking progress/);
  assert.equal(runtime.getTask(task.id).workerParentSessionId, active.id);
});

test('recovery prefers the dispatching coordinator, never chooses by list order or replaces a healthy binding', async (t) => {
  const store = new superagent.SuperagentStore(':memory:');
  const [one, two] = ['one', 'two'].map(id => ({ id, meta: { agentPreset: 'superagent-coordinator' } }));
  const services = {
    agents: { list: () => [one, two] },
    workspaceRegistry: { archivedSessionIds: ['old'] },
    sessionController: { resolveAgent: async id => ({ agent: id === one.id ? one : two }) },
  };
  const runtime = new superagent.SuperagentRuntime({ get: key => services[key] }, store);
  t.after(() => { runtime.stop(); store.close(); });
  runtime.setMasterSession('old');
  await assert.rejects(runtime.ensureMasterSession(), /多个.*master\/bind/);
  assert.equal(store.getMasterSessionId(), 'old');
  store.setPaused(true);
  const dispatch = superagent.createMasterTools(runtime).find(tool => tool.name === 'superagent_dispatch');
  await dispatch.execute({ title: 'Choose', brief: 'Select active coordinator' }, { agent: two });
  assert.equal(store.getMasterSessionId(), two.id);
  await dispatch.execute({ title: 'Keep', brief: 'Keep the binding' }, { agent: one });
  assert.deepEqual(await runtime.ensureMasterSession(), { sessionId: two.id, created: false });
});

test('concurrent recovery creates a single new coordinator when no eligible root is live', async (t) => {
  const store = new superagent.SuperagentStore(':memory:');
  const spawned = [];
  const coordinator = { id: 'new', meta: { agentPreset: 'superagent-coordinator' } };
  const child = { ...coordinator, id: 'child', session: { header: { delegationDepth: 1 } } };
  const services = {
    agents: { list: () => [child, { id: 'worker', meta: { agentPreset: 'superagent-worker' } }] },
    workspaceRegistry: { archivedSessionIds: ['old'] },
    sessionController: {
      async create(req) { spawned.push(req); return { sessionId: coordinator.id }; },
      async resolveAgent(id) { assert.equal(id, coordinator.id); return { agent: coordinator }; },
    },
  };
  const runtime = new superagent.SuperagentRuntime({ get: key => services[key] }, store);
  t.after(() => { runtime.stop(); store.close(); });
  runtime.setMasterSession('old');
  const [opened, resolved] = await Promise.all([runtime.ensureMasterSession(), runtime.ensureMasterAgent()]);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].agentPreset, 'superagent-coordinator');
  assert.deepEqual(opened, { sessionId: coordinator.id, created: true });
  assert.equal(resolved, coordinator);
  assert.equal(store.getMasterSessionId(), coordinator.id);
});

test('an archived parent or a missing report tool fails before admission and releases the slot', async (t) => {
  const store = new superagent.SuperagentStore(':memory:');
  const main = { id: 'main' };
  const archivedSessionIds = [main.id];
  let launches = 0;
  const services = {
    workspaceRegistry: { archivedSessionIds },
    sessionController: { resolveAgent: async () => ({ agent: main }), prompt: async () => {} },
    subagents: {
      getProvider: () => ({ continuable: true }),
      async startActivation({ childId, agentPreset }) {
        launches++;
        const ctx = {
          tools: { register: () => () => {}, getAll: () => [] },
          systemPrompt: { section: () => () => {} },
        };
        await runtime.onAgentCreated({ id: childId, ctx, session: { id: childId, header: { agentPreset } } });
        assert.fail('must not submit a prompt without superagent_report');
      },
    },
  };
  const runtime = new superagent.SuperagentRuntime({ get: key => services[key] }, store);
  t.after(() => { runtime.stop(); store.close(); });
  runtime.setMasterSession(main.id);
  const task = store.createTask({ title: 'Probe', brief: 'Check dispatch' });
  await runtime.pumpEffects();
  assert.equal(launches, 0);
  assert.equal(store.getTask(task.id).status, 'failed');
  assert.match(store.getTask(task.id).error, /归档/);
  archivedSessionIds.pop();
  store.retryTask(task.id);
  await t.waitFor(() => assert.ok(!runtime.pumping));
  await runtime.pumpEffects();
  assert.equal(launches, 1);
  assert.equal(store.getTask(task.id).status, 'failed');
  assert.match(store.getTask(task.id).error, /superagent_report/);
  assert.equal(store.countRunning(), 0);
  assert.equal(runtime.pendingWorkerTasks.size, 0);
});

test('no model reply or a stopped turn never triggers a nudge; real unreported replies still do', (t) => {
  const store = new superagent.SuperagentStore(':memory:');
  const runtime = new superagent.SuperagentRuntime({ get: () => null }, store);
  t.after(() => { runtime.stop(); store.close(); });
  for (const reason of ['blocked', 'aborted', 'interrupted', 'completed', 'answered']) {
    const task = store.createTask({ title: reason, brief: 'Probe turn accounting' });
    const session = { id: reason };
    store.markTaskLaunching(task.id, session.id);
    const turn = () => {
      runtime.handleSessionEvent(session, { type: 'turn/start' });
      if (reason === 'answered') runtime.handleSessionEvent(session, { type: 'assistant/message' });
      runtime.handleSessionEvent(session, { type: 'turn/end', data: { reason: { kind: reason === 'answered' ? 'completed' : reason } } });
    };
    turn();
    const current = store.getTask(task.id);
    if (reason === 'answered') {
      assert.equal(current.idleNudges, 1);
      turn();
      assert.equal(store.getTask(task.id).status, 'waiting_human');
    } else {
      assert.equal(current.idleNudges, 0);
      assert.equal(current.status, 'failed');
      assert.equal(current.turns, 0);
    }
  }
  assert.equal(store.dueEffects().filter(e => e.kind === 'deliver_worker').length, 1);
});

test('native DSH ctx.subagents: spawns workers as continuable children, routes messages/retries/interrupts, and enriches workerParentSessionId', async (t) => {
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  const sessionController = createMockSessionController(ctx);
  ctx.provide('sessionController');
  ctx.set('sessionController', sessionController);

  const liveAgents = new Map();
  const liveSessions = new Map();
  ctx.provide('agents', {
    get: (id) => liveAgents.get(id),
    list: () => [...liveAgents.values()],
  });
  ctx.provide('sessions', {
    get: (id) => liveSessions.get(id),
  });

  const activations = [];
  const sentMessages = [];
  const interrupts = [];
  const selectedModels = [];
  let capacityBlocked = true;

  ctx.provide('subagents', {
    getProvider: (name) => (name === 'spawn' ? { name: 'spawn', continuable: true } : undefined),
    capacityOf: () => (capacityBlocked ? { running: 8, limit: 8 } : { running: 0, limit: 8 }),
    async startActivation(spec) {
      activations.push(spec);
      const childId = spec.childId;
      const childCtx = new Context();
      await childCtx.plugin(SessionDataService);
      await childCtx.plugin(SessionProjections);
      await childCtx.plugin(SystemPrompt);
      await childCtx.plugin(Tools);
      childCtx.tools.setRoot(new NativeToolRegistry());
      const session = {
        id: childId,
        header: {
          id: childId,
          parentSession: spec.parent.id,
          origin: 'subagent',
          agentPreset: spec.agentPreset,
          cwd: spec.cwd,
        },
      };
      const childAgent = {
        id: childId,
        ctx: childCtx,
        session,
        meta: { agentPreset: spec.agentPreset },
      };
      liveAgents.set(childId, childAgent);
      liveSessions.set(childId, session);
      await ctx.serial('agent/created', { agent: childAgent });
      assert.ok(childCtx.tools.getAll(childAgent).some(tool => tool.name === 'superagent_report'));
      return {
        childId,
        name: 'agent-1',
        messageId: 'msg-1',
        result: Promise.resolve({ output: [], stopReason: 'completed' }),
        dispose: async () => {},
      };
    },
    async sendMessage(sender, targetId, content) {
      sentMessages.push({ senderId: sender.id, targetId, content });
      return 'msg-followup';
    },
    async selectModel(childId, selection, authority) {
      selectedModels.push({ childId, selection, authority });
      return selection;
    },
    interrupt(targetId, authority) {
      interrupts.push({ targetId, authority });
    },
  });

  const store = new superagent.SuperagentStore(':memory:', { maxConcurrent: 3, defaultCwd: '/tmp' });
  store.updateSettings({ defaultProvider: 'deepseek', defaultModel: 'deepseek-reasoner' });
  const runtime = new superagent.SuperagentRuntime(ctx, store, { defaultCwd: '/tmp', pollIntervalMs: 60_000 });
  t.after(() => { runtime.stop(); store.close(); });
  ctx.on('agent/created', ({ agent }) => runtime.onAgentCreated(agent));
  runtime.start();

  const { sessionId: masterId } = await runtime.ensureMasterSession({ cwd: '/tmp' });
  const rootCreatesAfterMaster = sessionController.get(masterId) ? 1 : 0;
  assert.equal(rootCreatesAfterMaster, 1);

  const waitPump = async () => {
    await runtime.pumpEffects();
    while (runtime.pumping) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await runtime.pumpEffects();
  };

  const task = await runtime.dispatchTask({ title: '调研子代理', brief: '检查侧面板展示', role: 'researcher', cwd: '/tmp' });
  await waitPump();
  // While subagent pool is full, task stays queued without creating a root session.
  assert.equal(store.getTask(task.id).status, 'queued');
  assert.equal(activations.length, 0);

  capacityBlocked = false;
  await waitPump();

  assert.equal(activations.length, 1);
  assert.equal(activations[0].provider, 'spawn');
  assert.equal(activations[0].parent.id, masterId);
  assert.equal(activations[0].agentPreset, 'superagent-researcher');
  assert.equal(activations[0].delivery, 'caller');
  assert.equal(activations[0].label, '[Research] 调研子代理');
  assert.deepEqual(activations[0].agentOptions, { provider: 'deepseek', model: 'deepseek-reasoner' });

  const running = runtime.getTaskWithReports(task.id);
  assert.equal(running.status, 'running');
  assert.equal(running.workerParentSessionId, masterId);
  assert.equal(sessionController.get(running.workerSessionId), undefined, 'must not create worker via sessionController.create');

  // superagent_report was attached during agent/created before startActivation resolved.
  const childAgent = liveAgents.get(running.workerSessionId);
  const reportTool = childAgent.ctx.tools.getAll().find((tool) => tool.name === 'superagent_report');
  assert.ok(reportTool, 'subagent worker must receive superagent_report during agent/created');

  // Follow-up message routes through ctx.subagents.sendMessage.
  await runtime.messageWorker(task.id, '补充核对边界条件');
  await waitPump();
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].senderId, masterId);
  assert.equal(sentMessages[0].targetId, running.workerSessionId);
  assert.match(sentMessages[0].content[0].text, /补充核对边界条件/);

  // Cancel interrupts via ctx.subagents.interrupt({ kind: 'user' }), not sessionController.cancel.
  await runtime.cancelTask(task.id, '不再需要');
  assert.deepEqual(interrupts, [{ targetId: running.workerSessionId, authority: { kind: 'user' } }]);
  assert.equal(sessionController.cancelled.length, 0);

  // Retry reuses the existing subagent via selectModel + sendMessage.
  await runtime.retryTask(task.id, '重新执行一次');
  await waitPump();
  assert.equal(selectedModels.length, 1);
  assert.equal(selectedModels[0].childId, running.workerSessionId);
  assert.equal(sentMessages.length, 2);
  assert.match(sentMessages[1].content[0].text, /重新执行一次/);

  const overview = await runtime.getOverview({ status: 'all' });
  assert.equal(overview.tasks[0].workerParentSessionId, masterId);

  // A previously broken session cannot change its locked preset. Never
  // replay a follow-up automatically. An explicit retry can start a new child.
  childAgent.session.header.agentPreset = 'superagent-coordinator';
  ctx.provide('agentPresets', {
    composedPreset: scope => scope === childAgent.ctx ? 'superagent-coordinator' : 'superagent-researcher',
    async select() { throw Object.assign(new Error('locked'), { code: 'agent-preset/locked' }); },
  });
  await runtime.messageWorker(task.id, '这条消息不应发给总管');
  await waitPump();
  assert.equal(store.getTask(task.id).status, 'failed');
  assert.match(store.getTask(task.id).error, /agent-preset\/locked/);
  assert.equal(activations.length, 1);
  assert.equal(sentMessages.length, 2);
  await runtime.retryTask(task.id, '恢复执行');
  await waitPump();
  assert.equal(activations.length, 2);
  assert.equal(activations[1].agentPreset, 'superagent-researcher');
  assert.notEqual(activations[1].childId, running.workerSessionId);
  assert.equal(store.getTask(task.id).workerSessionId, activations[1].childId);
  assert.equal(store.getWorkerParent(running.workerSessionId), null);
  assert.equal(sentMessages.length, 2);
});

test('clearFinishedTasks cleans merged & cancelled worktrees, protects unmerged done worktrees, and cleanupWorktree supports forceDeleteBranch', async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'corilo-sa-wt-clear-'));
  const repoDir = join(tempDir, 'repo');
  const wtBaseDir = join(tempDir, 'worktrees');
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  execFileSync('git', ['init', '-b', 'main', repoDir], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test']);
  writeFileSync(join(repoDir, 'base.txt'), 'init\n');
  execFileSync('git', ['-C', repoDir, 'add', '.']);
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });

  const store = new superagent.SuperagentStore(join(tempDir, 'sa.db'));
  const fakeCtx = { get: () => null };
  const runtime = new superagent.SuperagentRuntime(fakeCtx, store, {
    dataRoot: tempDir,
    worktreeBaseDir: wtBaseDir,
    pollIntervalMs: 60_000,
  });
  t.after(() => {
    runtime.stop();
    store.close();
  });

  // 1. Merged done task -> worktree + branch should be cleaned and task deleted
  const mergedTask = store.createTask({ title: 'Merged WT', brief: 'b', cwd: repoDir, isolateWorktree: true });
  const wtMerged = await createGitWorktree(repoDir, mergedTask.id, wtBaseDir);
  store.markTaskLaunching(mergedTask.id, 'sess-m', { worktreePath: wtMerged.worktreePath, worktreeBranch: wtMerged.worktreeBranch });
  writeFileSync(join(wtMerged.worktreePath, 'merged.txt'), 'ok\n');
  execFileSync('git', ['-C', wtMerged.worktreePath, 'add', '.']);
  execFileSync('git', ['-C', wtMerged.worktreePath, 'commit', '-m', 'merged change'], { stdio: 'ignore' });
  store.recordReport(mergedTask.id, { kind: 'ready', summary: 'done' });
  await runtime.mergeWorktree(mergedTask.id);

  // 2. Cancelled unmerged task -> worktree + branch should be force-deleted and task deleted
  const cancelledTask = store.createTask({ title: 'Cancelled WT', brief: 'b', cwd: repoDir, isolateWorktree: true });
  const wtCancelled = await createGitWorktree(repoDir, cancelledTask.id, wtBaseDir);
  store.markTaskLaunching(cancelledTask.id, 'sess-c', { worktreePath: wtCancelled.worktreePath, worktreeBranch: wtCancelled.worktreeBranch });
  writeFileSync(join(wtCancelled.worktreePath, 'cancelled.txt'), 'discard\n');
  execFileSync('git', ['-C', wtCancelled.worktreePath, 'add', '.']);
  execFileSync('git', ['-C', wtCancelled.worktreePath, 'commit', '-m', 'discarded commit'], { stdio: 'ignore' });
  store.cancelTask(cancelledTask.id, '不再需要');

  // 3. Unmerged done task -> MUST be preserved (row, worktree dir, and branch all intact!)
  const unmergedTask = store.createTask({ title: 'Unmerged Done WT', brief: 'b', cwd: repoDir, isolateWorktree: true });
  const wtUnmerged = await createGitWorktree(repoDir, unmergedTask.id, wtBaseDir);
  store.markTaskLaunching(unmergedTask.id, 'sess-u', { worktreePath: wtUnmerged.worktreePath, worktreeBranch: wtUnmerged.worktreeBranch });
  writeFileSync(join(wtUnmerged.worktreePath, 'unmerged.txt'), 'keep me\n');
  execFileSync('git', ['-C', wtUnmerged.worktreePath, 'add', '.']);
  execFileSync('git', ['-C', wtUnmerged.worktreePath, 'commit', '-m', 'unmerged commit'], { stdio: 'ignore' });
  store.recordReport(unmergedTask.id, { kind: 'ready', summary: 'ready for review' });

  // 4. Plain done task without worktree -> deleted normally
  const plainTask = store.createTask({ title: 'Plain Done', brief: 'b', cwd: repoDir });
  store.recordReport(plainTask.id, { kind: 'ready', summary: 'done' });

  const result = await runtime.clearFinishedTasks();
  assert.deepEqual(result, { deleted: 3, skippedUnmerged: 1, cleanedWorktrees: 2 });

  // Merged & cancelled worktrees and branches are gone; rows deleted
  assert.equal(store.getTask(mergedTask.id), null);
  assert.equal(store.getTask(cancelledTask.id), null);
  assert.equal(store.getTask(plainTask.id), null);
  assert.equal(existsSync(wtMerged.worktreePath), false);
  assert.equal(existsSync(wtCancelled.worktreePath), false);

  const branches = execFileSync('git', ['-C', repoDir, 'branch', '--list'], { encoding: 'utf8' });
  assert.doesNotMatch(branches, new RegExp(mergedTask.id));
  assert.doesNotMatch(branches, new RegExp(cancelledTask.id));

  // Unmerged done task is completely protected
  assert.ok(store.getTask(unmergedTask.id), 'unmerged done task row must remain');
  assert.equal(existsSync(wtUnmerged.worktreePath), true, 'unmerged worktree directory must remain');
  assert.match(branches, new RegExp(unmergedTask.id), 'unmerged branch must remain');

  // Discarding the unmerged worktree via cleanupWorktree(..., { deleteBranch: true, forceDeleteBranch: true }) cleans both dir and branch
  const cleaned = await runtime.cleanupWorktree(unmergedTask.id, { deleteBranch: true, forceDeleteBranch: true });
  assert.equal(cleaned.cleaned, true);
  assert.equal(cleaned.branchDeleted, true);
  assert.equal(existsSync(wtUnmerged.worktreePath), false);
  const branchesAfter = execFileSync('git', ['-C', repoDir, 'branch', '--list'], { encoding: 'utf8' });
  assert.doesNotMatch(branchesAfter, new RegExp(unmergedTask.id));
});

test('host /dispatch command registers via ctx.inject(commands) and dispatches 0-token worker tasks', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'corilo-sa-cmd-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));

  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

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

  const registeredCommands = new Map();
  ctx.provide('commands');
  ctx.set('commands', {
    register(def) {
      registeredCommands.set(def.name, def);
      return () => registeredCommands.delete(def.name);
    },
  });

  await ctx.plugin(superagent, { root: dataDir, maxConcurrent: 2 });

  const dispatchCmd = registeredCommands.get('dispatch');
  assert.ok(dispatchCmd, '/dispatch command must be registered');
  assert.ok(dispatchCmd.input?.hint, '/dispatch must declare an input hint');

  // Bare invocation returns status summary without dispatching
  const bareRes = await dispatchCmd.handler({
    rawInput: '   ',
    agent: { id: 'sess-user', cwd: dataDir },
    attachments: [],
    signal: new AbortController().signal,
  });
  assert.equal(bareRes.kind, 'success');
  assert.match(bareRes.text, /0 running, 0 queued/);

  // Argued invocation dispatches a worker task with 0 LLM tokens
  const runRes = await dispatchCmd.handler({
    rawInput: '  Refactor auth middleware\nAdd unit tests for token expiry  ',
    agent: { id: 'sess-user', cwd: dataDir },
    attachments: [],
    signal: new AbortController().signal,
  });
  assert.equal(runRes.kind, 'success');
  assert.match(runRes.text, /Dispatched \[sa-[a-f0-9]+\] Refactor auth middleware/);

  const statusRoute = routes.get('/api/corilo-superagent/status');
  const statusJson = await (await statusRoute.fetch(new Request('http://localhost/api/corilo-superagent/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }))).json();
  assert.equal(statusJson.ok, true);
  assert.equal(statusJson.value.queued, 1);
  assert.equal(statusJson.value.tasks[0].title, 'Refactor auth middleware');
  assert.equal(statusJson.value.tasks[0].role, 'worker');

  // Subagent session is rejected by /dispatch
  const subagentRes = await dispatchCmd.handler({
    rawInput: 'Should fail from subagent',
    agent: { id: 'child-1', cwd: dataDir, session: { header: { origin: 'subagent', parentSession: 'sess-user', delegationDepth: 1 } } },
    attachments: [],
    signal: new AbortController().signal,
  });
  assert.equal(subagentRes.kind, 'error');
  assert.match(subagentRes.text, /subagent/i);

  // Aborted signal is rejected by /dispatch
  const ac = new AbortController();
  ac.abort();
  const abortedRes = await dispatchCmd.handler({
    rawInput: 'Aborted dispatch',
    agent: { id: 'sess-user', cwd: dataDir },
    attachments: [],
    signal: ac.signal,
  });
  assert.equal(abortedRes.kind, 'error');
});

test('Master Session scope.tools.guard blocks send_message/interrupt_agent/wait_agent on SuperAgent workers while allowing non-SuperAgent subagents', async (t) => {
  const { SuperagentStore } = await import('../src/host/store.js');
  const { SuperagentRuntime } = await import('../src/host/runtime.js');
  const { buildMasterPrompt } = await import('../src/host/prompts.js');

  const prompt = buildMasterPrompt({ masterSessionId: 'sess-master', maxConcurrent: 3 });
  assert.match(prompt, /send_message/);
  assert.match(prompt, /interrupt_agent/);
  assert.match(prompt, /wait_agent/);
  assert.match(prompt, /subagent_fork/);

  const store = new SuperagentStore(':memory:');
  const ctx = new Context();
  t.after(async () => {
    runtime.stop();
    store.close();
    await ctx.fiber.dispose();
  });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  const liveAgents = new Map();
  ctx.provide('agents');
  ctx.set('agents', {
    get: (id) => liveAgents.get(id),
    list: () => [...liveAgents.values()],
  });

  const runtime = new SuperagentRuntime(ctx, store, { dataRoot: ':memory:', pollIntervalMs: 60_000 });
  store.setMasterSessionId('sess-master');

  const masterAgent = {
    id: 'sess-master',
    ctx,
    session: { id: 'sess-master', header: { agentPreset: 'superagent-coordinator' } },
  };
  liveAgents.set('sess-master', masterAgent);
  assert.equal(runtime.decorateAgent(masterAgent), true);

  // Create a running SuperAgent worker task
  const task = store.createTask({ title: 'Guarded worker', brief: 'Run tests' });
  store.markTaskLaunching(task.id, 'worker-sess-1', { parentSessionId: 'sess-master' });
  liveAgents.set('worker-sess-1', {
    id: 'worker-sess-1',
    session: { id: 'worker-sess-1', header: { parentSession: 'sess-master', origin: 'subagent' } },
  });

  // send_message / interrupt_agent / wait_agent targeting SuperAgent worker MUST be blocked
  const sendDenial = ctx.tools.checkGuards({
    name: 'send_message',
    arguments: { agent: 'worker-sess-1', message: 'hello' },
    agent: masterAgent,
  });
  assert.ok(sendDenial?.reason, 'send_message targeting SuperAgent worker must be blocked');
  assert.match(sendDenial.reason, /superagent_message/);

  const interruptDenial = ctx.tools.checkGuards({
    name: 'interrupt_agent',
    arguments: { agent: 'worker-sess-1' },
    agent: masterAgent,
  });
  assert.ok(interruptDenial?.reason, 'interrupt_agent targeting SuperAgent worker must be blocked');
  assert.match(interruptDenial.reason, /superagent_cancel/);

  const waitTargetDenial = ctx.tools.checkGuards({
    name: 'wait_agent',
    arguments: { agent: 'worker-sess-1', timeout_ms: 10000 },
    agent: masterAgent,
  });
  assert.ok(waitTargetDenial?.reason, 'wait_agent targeting SuperAgent worker must be blocked');
  assert.match(waitTargetDenial.reason, /\[Superagent Report\]/);

  const waitBareDenial = ctx.tools.checkGuards({
    name: 'wait_agent',
    arguments: { timeout_ms: 10000 },
    agent: masterAgent,
  });
  assert.ok(waitBareDenial?.reason, 'bare wait_agent with only SuperAgent workers running must be blocked');

  // Non-SuperAgent child (e.g. subagent_fork) MUST still be allowed
  liveAgents.set('fork-sess-1', {
    id: 'fork-sess-1',
    session: { id: 'fork-sess-1', header: { parentSession: 'sess-master', origin: 'subagent' } },
  });
  assert.equal(
    ctx.tools.checkGuards({
      name: 'send_message',
      arguments: { agent: 'fork-sess-1', message: 'second opinion?' },
      agent: masterAgent,
    }),
    undefined,
  );
  assert.equal(
    ctx.tools.checkGuards({
      name: 'interrupt_agent',
      arguments: { agent: 'fork-sess-1' },
      agent: masterAgent,
    }),
    undefined,
  );
  assert.equal(
    ctx.tools.checkGuards({
      name: 'wait_agent',
      arguments: { timeout_ms: 10000 },
      agent: masterAgent,
    }),
    undefined,
  );
});

test('clearFinishedTasks SQL atomically protects uncleaned worktrees and merge/cleanup reject running tasks with 409', async (t) => {
  const { SuperagentStore } = await import('../src/host/store.js');
  const { SuperagentRuntime } = await import('../src/host/runtime.js');

  const store = new SuperagentStore(':memory:');
  const runtime = new SuperagentRuntime({ get: () => null }, store, { dataRoot: ':memory:', pollIntervalMs: 60_000 });
  t.after(() => {
    runtime.stop();
    store.close();
  });

  // 1. Running worktree task -> mergeWorktree & cleanupWorktree reject with 409
  const runningTask = store.createTask({ title: 'Running WT', brief: 'Active work', cwd: '/tmp', isolateWorktree: true });
  store.markTaskLaunching(runningTask.id, 'sess-run-wt', {
    worktreePath: '/tmp/fake-wt-running',
    worktreeBranch: `superagent/${runningTask.id}`,
  });
  await assert.rejects(() => runtime.mergeWorktree(runningTask.id), { status: 409 });
  await assert.rejects(() => runtime.cleanupWorktree(runningTask.id), { status: 409 });

  // 2. Finished task with uncleaned worktree MUST NOT be deleted by store.clearFinishedTasks() even with empty excludeIds
  const uncleanedTask = store.createTask({ title: 'Uncleaned Done WT', brief: 'Keep me', cwd: '/tmp', isolateWorktree: true });
  store.markTaskLaunching(uncleanedTask.id, 'sess-uncleaned-wt', {
    worktreePath: '/tmp/fake-wt-uncleaned',
    worktreeBranch: `superagent/${uncleanedTask.id}`,
  });
  store.recordReport(uncleanedTask.id, { kind: 'ready', summary: 'Done' });

  const plainDoneTask = store.createTask({ title: 'Plain Done', brief: 'Deletable' });
  store.markTaskLaunching(plainDoneTask.id, 'sess-plain-done');
  store.recordReport(plainDoneTask.id, { kind: 'ready', summary: 'Done' });

  const res = store.clearFinishedTasks([]);
  assert.equal(res.count, 1, 'only plain finished task should be deleted');
  assert.equal(store.getTask(plainDoneTask.id), null);
  assert.ok(store.getTask(uncleanedTask.id), 'finished task with uncleaned worktree must survive clearFinishedTasks');

  // Once marked cleaned, clearFinishedTasks removes it cleanly
  store.markWorktreeCleaned(uncleanedTask.id);
  const res2 = store.clearFinishedTasks([]);
  assert.equal(res2.count, 1);
  assert.equal(store.getTask(uncleanedTask.id), null);
});

test('guardMasterSubagentControl blocks cold/evicted workers via subagentCatalog and blocks wait_agent during queued/pending work', async (t) => {
  const { SuperagentStore } = await import('../src/host/store.js');
  const { SuperagentRuntime } = await import('../src/host/runtime.js');

  const store = new SuperagentStore(':memory:');
  const ctx = new Context();
  t.after(async () => {
    runtime.stop();
    store.close();
    await ctx.fiber.dispose();
  });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  const liveAgents = new Map();
  ctx.provide('agents');
  ctx.set('agents', {
    get: (id) => liveAgents.get(id),
    list: () => [...liveAgents.values()],
  });

  // Expose durable subagentCatalog projection for a cold/evicted worker ("agent-1")
  const masterSession = { id: 'sess-master', header: { agentPreset: 'superagent-coordinator' } };
  const catalogEntries = [
    { id: 'worker-cold-1', name: 'agent-1', mode: 'continuable', label: '[Worker] Cold task', createdAt: 1000 },
    { id: 'fork-cold-2', name: 'agent-2', mode: 'continuable', label: 'Fork helper', createdAt: 1001 },
  ];
  const origGetProjections = ctx.sessionProjections.getProjections.bind(ctx.sessionProjections);
  ctx.sessionProjections.getProjections = (session, keys) => {
    if (session === masterSession && Array.isArray(keys) && keys.includes('subagentCatalog')) {
      return { values: { subagentCatalog: catalogEntries } };
    }
    return origGetProjections(session, keys);
  };

  const runtime = new SuperagentRuntime(ctx, store, { dataRoot: ':memory:', pollIntervalMs: 60_000 });
  store.setMasterSessionId('sess-master');

  const masterAgent = {
    id: 'sess-master',
    ctx,
    session: masterSession,
  };
  liveAgents.set('sess-master', masterAgent);
  assert.equal(runtime.decorateAgent(masterAgent), true);

  // 1. Cold/evicted SuperAgent worker (NOT in liveAgents!) resolved by short name "agent-1" via subagentCatalog
  const coldTask = store.createTask({ title: 'Cold Worker Task', brief: 'Finished earlier' });
  store.markTaskLaunching(coldTask.id, 'worker-cold-1', { parentSessionId: 'sess-master' });
  store.recordReport(coldTask.id, { kind: 'ready', summary: 'Done' });
  assert.equal(liveAgents.has('worker-cold-1'), false, 'worker-cold-1 must not be in live agents');

  const coldSendDenial = ctx.tools.checkGuards({
    name: 'send_message',
    arguments: { agent: 'agent-1', message: 'resume please' },
    agent: masterAgent,
  });
  assert.ok(coldSendDenial?.reason, 'send_message by subagentCatalog name "agent-1" must be blocked');
  assert.match(coldSendDenial.reason, /superagent_message/);

  const coldInterruptDenial = ctx.tools.checkGuards({
    name: 'interrupt_agent',
    arguments: { agent: 'agent-1' },
    agent: masterAgent,
  });
  assert.ok(coldInterruptDenial?.reason, 'interrupt_agent by subagentCatalog name "agent-1" must be blocked');
  assert.match(coldInterruptDenial.reason, /superagent_cancel/);

  // Non-SuperAgent cold subagent ("agent-2") in subagentCatalog remains allowed
  assert.equal(
    ctx.tools.checkGuards({
      name: 'send_message',
      arguments: { agent: 'agent-2', message: 'ping fork' },
      agent: masterAgent,
    }),
    undefined,
  );

  // 2. Bare wait_agent is allowed when no SuperAgent tasks are running, queued, or pending
  assert.equal(store.countRunning(), 0);
  assert.equal(store.getStats().queued, 0);
  assert.equal(runtime.pendingWorkerTasks.size, 0);
  assert.equal(
    ctx.tools.checkGuards({ name: 'wait_agent', arguments: { timeout_ms: 5000 }, agent: masterAgent }),
    undefined,
  );

  // 3. Bare wait_agent MUST be blocked while a task is still queued (countRunning === 0)
  const queuedTask = store.createTask({ title: 'Queued Task', brief: 'Waiting to launch' });
  assert.equal(store.countRunning(), 0);
  assert.equal(store.getStats().queued, 1);
  const queuedWaitDenial = ctx.tools.checkGuards({
    name: 'wait_agent',
    arguments: { timeout_ms: 5000 },
    agent: masterAgent,
  });
  assert.ok(queuedWaitDenial?.reason, 'wait_agent must be blocked while a SuperAgent task is queued');

  // Cancel queued task so queued === 0, then verify pendingWorkerTasks alone also blocks wait_agent
  store.cancelTask(queuedTask.id, 'done testing queued');
  assert.equal(store.getStats().queued, 0);
  assert.equal(store.countRunning(), 0);
  runtime.pendingWorkerTasks.set('pending-sess-1', { taskId: coldTask.id });
  const pendingWaitDenial = ctx.tools.checkGuards({
    name: 'wait_agent',
    arguments: { timeout_ms: 5000 },
    agent: masterAgent,
  });
  assert.ok(pendingWaitDenial?.reason, 'wait_agent must be blocked while pendingWorkerTasks is non-empty');
  runtime.pendingWorkerTasks.delete('pending-sess-1');
});

test('idle escalation pauses task with plain Chinese copy and decideTask cancels on 取消任务', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-idle-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const ctx = new Context();
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  t.after(() => ctx.fiber.dispose());

  const store = new superagent.SuperagentStore(join(dir, 'superagent.sqlite'));
  const runtime = new superagent.SuperagentRuntime(ctx, store, {
    defaultCwd: dir,
    pollIntervalMs: 60_000,
  });
  t.after(() => { runtime.stop(); store.close(); });

  const task = store.createTask({ title: '提取 EPUB', brief: '提取并整理摘要', cwd: dir });
  store.markTaskLaunching(task.id, 'worker-idle-1');

  function emitTurnEnd(sessionId, turn) {
    const data = new ReadonlyArraySessionData({
      header: { id: sessionId }, inheritedEventCount: 0, events: [],
    }, ctx.sessionData);
    const session = { id: sessionId, readonlyView: () => data };
    const baseSeq = turn * 10;
    runtime.handleSessionEvent(session, { seq: baseSeq, type: 'turn/start', data: { turn } });
    runtime.handleSessionEvent(session, { seq: baseSeq + 1, type: 'assistant/message', data: { turn, step: 1 } });
    runtime.handleSessionEvent(session, { seq: baseSeq + 2, type: 'turn/end', data: { turn, reason: { kind: 'completed' } } });
  }

  // First clean turn end without superagent_report nudges the worker once
  emitTurnEnd('worker-idle-1', 1);
  const afterFirst = store.getTask(task.id);
  assert.equal(afterFirst.status, 'running');
  assert.equal(afterFirst.idleNudges, 1);

  // Second clean turn end escalates to waiting_human with plain Chinese options
  emitTurnEnd('worker-idle-1', 2);
  const afterSecond = store.getTask(task.id);
  assert.equal(afterSecond.status, 'waiting_human');
  assert.equal(afterSecond.lastSummary, 'Worker 停止了回复但没有提交任务结果，已暂停并释放并发名额。');
  assert.equal(afterSecond.humanAction, '你可以让 Worker 整理目前进展并提交结果、继续执行原任务，或直接取消。');
  assert.deepEqual(afterSecond.decisionOptions, ['整理当前结果并提交', '继续执行原任务', '取消任务']);

  // Choosing 取消任务 cancels the task directly
  const cancelled = await runtime.decideTask(task.id, '取消任务');
  assert.equal(cancelled.status, 'cancelled');
});
