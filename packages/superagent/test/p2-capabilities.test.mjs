import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectAgentTeams,
  detectVoiceInput,
  detectWorktrees,
} from '../src/host/capabilities.js';
import { SuperagentStore } from '../src/host/store.js';
import { SuperagentRuntime } from '../src/host/runtime.js';
import { registerSuperagentApi } from '../src/host/api.js';
import { buildMasterPrompt } from '../src/host/prompts.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeFakeCtx(services = {}) {
  const routes = new Map();
  return {
    routes,
    get(name) {
      return services[name] ?? null;
    },
    effect(fn) {
      return fn();
    },
    connection: {
      fetch: {
        routes,
        register(def) {
          routes.set(def.path, def);
          return () => routes.delete(def.path);
        },
      },
    },
  };
}

async function callApi(ctx, name, body = {}) {
  const route = ctx.routes.get(`/api/corilo-superagent/${name}`);
  assert.ok(route, `route /api/corilo-superagent/${name} must be registered`);
  const res = await route.fetch(new Request(`http://localhost/api/corilo-superagent/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
  return res.json();
}

test('detectWorktrees degrades cleanly when absent and reports honest engine when present', () => {
  assert.deepEqual(detectWorktrees(null), {
    available: false,
    dshWorktreeAvailable: false,
    engine: 'git-ops',
    supportsDiffMerge: false,
  });

  assert.deepEqual(detectWorktrees(makeFakeCtx({})), {
    available: false,
    dshWorktreeAvailable: false,
    engine: 'git-ops',
    supportsDiffMerge: false,
  });

  assert.deepEqual(detectWorktrees(makeFakeCtx({ worktrees: {} })), {
    available: false,
    dshWorktreeAvailable: false,
    engine: 'git-ops',
    supportsDiffMerge: false,
  });

  assert.deepEqual(detectWorktrees(makeFakeCtx({ worktrees: { create: async () => ({}) } })), {
    available: true,
    dshWorktreeAvailable: true,
    engine: 'git-ops',
    supportsDiffMerge: false,
  });
});

test('detectAgentTeams handles absent, non-live master, disabled, enabled, and writeScopeWarnings', () => {
  assert.deepEqual(detectAgentTeams(makeFakeCtx({}), null), {
    available: false,
    enabled: false,
    taskCount: 0,
    writeScopeWarningCount: 0,
  });

  const masterAgent = { id: 'master-1', session: { id: 'master-1' } };
  let enabled = false;
  let tasks = [];
  const teamSvc = {
    isEnabled: (agent) => agent === masterAgent && enabled,
    listTasks: (agent) => (agent === masterAgent ? tasks : []),
  };
  const ctx = makeFakeCtx({ agentTeams: teamSvc });

  // Service present, master not live yet
  assert.deepEqual(detectAgentTeams(ctx, null), {
    available: true,
    enabled: false,
    taskCount: 0,
    writeScopeWarningCount: 0,
  });

  // Service present, master live, team mode off
  assert.deepEqual(detectAgentTeams(ctx, masterAgent), {
    available: true,
    enabled: false,
    taskCount: 0,
    writeScopeWarningCount: 0,
  });

  // Enabled with tasks and overlapping writeScopeWarnings
  enabled = true;
  tasks = [
    { id: 'task-1', subject: 'A', status: 'in_progress', writeScopeWarnings: ['write scopes overlap with task-2'] },
    { id: 'task-2', subject: 'B', status: 'in_progress', writeScopeWarnings: ['write scopes overlap with task-1', 'nested overlap'] },
    { id: 'task-3', subject: 'C', status: 'pending', writeScopeWarnings: [] },
  ];
  assert.deepEqual(detectAgentTeams(ctx, masterAgent), {
    available: true,
    enabled: true,
    taskCount: 3,
    writeScopeWarningCount: 3,
  });
});

test('detectVoiceInput is strictly read-only and classifies unprepared vs recordable phases (ready/standby/waking)', () => {
  // Absent services
  assert.deepEqual(detectVoiceInput(makeFakeCtx({})), {
    enabled: false,
    ready: false,
    apiAvailable: false,
    phase: null,
    selection: null,
    providers: [],
  });

  // Present via speechToText only (unprepared), guard against prepare() or configure() calls
  let sideEffectCalled = false;
  const sttUnprepared = {
    snapshot: () => ({
      providers: [
        { id: 'sensevoice', name: 'SenseVoice Local', location: 'host-local', preparation: { phase: 'unprepared' } },
      ],
      selection: { mode: 'explicit', providerId: 'sensevoice', language: 'auto' },
    }),
    prepare() {
      sideEffectCalled = true;
      throw new Error('detectVoiceInput MUST NOT call prepare()');
    },
    configure() {
      sideEffectCalled = true;
      throw new Error('detectVoiceInput MUST NOT call configure()');
    },
  };
  const resUnprepared = detectVoiceInput(makeFakeCtx({ speechToText: sttUnprepared }));
  assert.equal(sideEffectCalled, false);
  assert.equal(resUnprepared.enabled, true);
  assert.equal(resUnprepared.ready, false);
  assert.equal(resUnprepared.apiAvailable, false);
  assert.equal(resUnprepared.phase, 'unprepared');
  assert.equal(resUnprepared.selection?.providerId, 'sensevoice');
  assert.equal(resUnprepared.providers.length, 1);
  assert.equal(resUnprepared.providers[0].ready, false);

  // Recordable phases via speechController.catalog(): ready, standby, waking
  for (const phase of ['ready', 'standby', 'waking']) {
    let ctrlSideEffect = false;
    const controller = {
      catalog: () => ({
        providers: [
          { id: 'deepseek-stt', name: 'DeepSeek Voice', location: 'cloud', preparation: { phase } },
        ],
        selection: { mode: 'auto', providerId: 'deepseek-stt', language: 'zh' },
        maxAudioBytes: 4 * 1024 * 1024,
        maxDurationSeconds: 120,
      }),
      prepare() {
        ctrlSideEffect = true;
        throw new Error('MUST NOT call controller.prepare()');
      },
      configure() {
        ctrlSideEffect = true;
        throw new Error('MUST NOT call controller.configure()');
      },
    };
    const res = detectVoiceInput(makeFakeCtx({ speechController: controller, speechToText: sttUnprepared }));
    assert.equal(ctrlSideEffect, false);
    assert.equal(sideEffectCalled, false);
    assert.equal(res.enabled, true);
    assert.equal(res.ready, true, `phase ${phase} should be recordable/ready`);
    assert.equal(res.apiAvailable, true);
    assert.equal(res.phase, phase);
    assert.equal(res.selection?.providerId, 'deepseek-stt');
    assert.equal(res.providers[0].ready, true);
  }
});

test('team/status and team/toggle API routes degrade cleanly when ctx.agentTeams is absent', async (t) => {
  const store = new SuperagentStore(':memory:');
  const ctx = makeFakeCtx({});
  const runtime = new SuperagentRuntime(ctx, store, { pollIntervalMs: 60_000 });
  t.after(() => {
    runtime.stop();
    store.close();
  });
  registerSuperagentApi(ctx, runtime);

  const statusRes = await callApi(ctx, 'team/status', {});
  assert.equal(statusRes.ok, true);
  assert.deepEqual(statusRes.value, {
    available: false,
    enabled: false,
    tasks: [],
    writeScopeWarnings: [],
  });

  const toggleRes = await callApi(ctx, 'team/toggle', { enabled: true });
  assert.equal(toggleRes.ok, false);
  assert.equal(toggleRes.error.code, 'superagent/501');

  const badArgRes = await callApi(ctx, 'team/toggle', { enabled: 'yes' });
  assert.equal(badArgRes.ok, false);

  const caps = await callApi(ctx, 'capabilities', {});
  assert.equal(caps.ok, true);
  assert.deepEqual(caps.value.worktrees, {
    available: false,
    dshWorktreeAvailable: false,
    engine: 'git-ops',
    supportsDiffMerge: false,
  });
  assert.deepEqual(caps.value.agentTeams, {
    available: false,
    enabled: false,
    taskCount: 0,
    writeScopeWarningCount: 0,
  });
  assert.equal(caps.value.voiceInput.enabled, false);
  assert.equal(caps.value.nativeSubagents, false);
  assert.equal(caps.value.schedule, false);
  assert.equal(caps.value.actionCards, false);
});

test('team/status and team/toggle resolve Master Session via ensureMasterAgent and return live tasks + writeScopeWarnings', async (t) => {
  const store = new SuperagentStore(':memory:');
  const liveAgents = new Map();
  let teamEnabled = false;
  let createCalls = 0;
  const mockTasks = [
    {
      id: 'task-1',
      revision: 1,
      subject: 'Update API handler',
      description: 'Edit api.js',
      status: 'in_progress',
      blockedBy: [],
      writeScopes: ['src/host/api.js'],
      ready: false,
      writeScopeWarnings: ['write scopes overlap with task-2'],
    },
    {
      id: 'task-2',
      revision: 1,
      subject: 'Add route tests',
      description: 'Edit api.js & test',
      status: 'pending',
      blockedBy: ['task-1'],
      writeScopes: ['src/host/api.js'],
      ready: false,
      writeScopeWarnings: ['write scopes overlap with task-1'],
    },
  ];
  const setEnabledCalls = [];
  const masterAgent = {
    id: 'master-team-1',
    session: { id: 'master-team-1', header: { agentPreset: 'superagent-coordinator' } },
  };
  const subagentChild = {
    id: 'child-subagent-1',
    session: { id: 'child-subagent-1', header: { origin: 'subagent', parentSession: 'master-team-1', delegationDepth: 1 } },
  };
  liveAgents.set(subagentChild.id, subagentChild);
  const sessionController = {
    create: async () => {
      createCalls += 1;
      liveAgents.set(masterAgent.id, masterAgent);
      return { sessionId: masterAgent.id };
    },
    resolveAgent: async (id) => {
      const agent = liveAgents.get(id);
      if (!agent) return { error: { code: 'session/not-found', message: 'not found' } };
      return { agent };
    },
    rename: async () => {},
  };
  let throwLeadRequired = false;
  const agentTeams = {
    isEnabled: (agent) => agent === masterAgent && teamEnabled,
    setEnabled: async (agent, next) => {
      if (throwLeadRequired) {
        const err = new Error('change Team mode from the root Session');
        err.code = 'TEAM_LEAD_REQUIRED';
        throw err;
      }
      setEnabledCalls.push({ agentId: agent.id, next });
      teamEnabled = next;
    },
    listTasks: (agent) => (agent === masterAgent && teamEnabled ? mockTasks : []),
  };
  const ctx = makeFakeCtx({
    agents: liveAgents,
    sessionController,
    agentTeams,
    worktrees: { create: async () => ({}) },
    actionCards: { registerKind: () => () => {} },
    speechController: {
      catalog: () => ({
        providers: [{ id: 'deepseek', name: 'DeepSeek', location: 'cloud', preparation: { phase: 'ready' } }],
        selection: { mode: 'auto', providerId: 'deepseek', language: 'auto' },
      }),
    },
  });

  const runtime = new SuperagentRuntime(ctx, store, { pollIntervalMs: 60_000 });
  t.after(() => {
    runtime.stop();
    store.close();
  });
  registerSuperagentApi(ctx, runtime);

  // Before master session exists: available true, enabled false, no crash
  const before = await callApi(ctx, 'team/status', {});
  assert.equal(before.ok, true);
  assert.deepEqual(before.value, {
    available: true,
    enabled: false,
    tasks: [],
    writeScopeWarnings: [],
  });

  // toggleTeam(false) with NO bound/live master session MUST NOT create a session!
  const disableNoMaster = await callApi(ctx, 'team/toggle', { enabled: false });
  assert.equal(disableNoMaster.ok, true);
  assert.deepEqual(disableNoMaster.value, {
    available: true,
    enabled: false,
    tasks: [],
    writeScopeWarnings: [],
  });
  assert.equal(createCalls, 0, 'toggleTeam(false) must not create a Master Session');
  assert.equal(store.getMasterSessionId(), null);

  // bindMasterSession rejects subagent sessions
  const bindSubagent = await callApi(ctx, 'master/bind', { sessionId: subagentChild.id });
  assert.equal(bindSubagent.ok, false);
  assert.equal(bindSubagent.error.code, 'superagent/400');

  // Toggle ON -> creates/resolves bound Master Session via ensureMasterAgent() and enables Team mode
  const enabledRes = await callApi(ctx, 'team/toggle', { enabled: true });
  assert.equal(enabledRes.ok, true);
  assert.equal(createCalls, 1);
  assert.equal(setEnabledCalls.length, 1);
  assert.deepEqual(setEnabledCalls[0], { agentId: 'master-team-1', next: true });
  assert.equal(enabledRes.value.available, true);
  assert.equal(enabledRes.value.enabled, true);
  assert.equal(enabledRes.value.tasks.length, 2);
  assert.equal(enabledRes.value.writeScopeWarnings.length, 2);
  assert.equal(enabledRes.value.writeScopeWarnings[0].taskId, 'task-1');

  // TEAM_LEAD_REQUIRED maps to HTTP 409
  throwLeadRequired = true;
  const leadErr = await callApi(ctx, 'team/toggle', { enabled: false });
  assert.equal(leadErr.ok, false);
  assert.equal(leadErr.error.code, 'superagent/409');
  throwLeadRequired = false;

  // Capabilities reflects live agentTeams, experimental worktrees (honest git-ops engine), ready voiceInput, and actionCards
  const caps = await callApi(ctx, 'capabilities', {});
  assert.equal(caps.ok, true);
  assert.deepEqual(caps.value.worktrees, {
    available: true,
    dshWorktreeAvailable: true,
    engine: 'git-ops',
    supportsDiffMerge: false,
  });
  assert.deepEqual(caps.value.agentTeams, {
    available: true,
    enabled: true,
    taskCount: 2,
    writeScopeWarningCount: 2,
  });
  assert.equal(caps.value.voiceInput.enabled, true);
  assert.equal(caps.value.voiceInput.ready, true);
  assert.equal(caps.value.actionCards, true);
  assert.deepEqual(runtime.getWorktreeBackendInfo(), {
    available: true,
    dshWorktreeAvailable: true,
    engine: 'git-ops',
    supportsDiffMerge: false,
  });

  // Toggle OFF
  const disabledRes = await callApi(ctx, 'team/toggle', { enabled: false });
  assert.equal(disabledRes.ok, true);
  assert.equal(disabledRes.value.enabled, false);
  assert.deepEqual(disabledRes.value.tasks, []);
  assert.deepEqual(disabledRes.value.writeScopeWarnings, []);
});

test('Coordinator prompt includes native Agent Team guidance and superagent_dispatch fallback', () => {
  const prompt = buildMasterPrompt({ masterSessionId: 'm-1', maxConcurrent: 3 });
  assert.match(prompt, /team_task_create/);
  assert.match(prompt, /team_task_list/);
  assert.match(prompt, /team_task_update/);
  assert.match(prompt, /writeScopeWarnings/);
  assert.match(prompt, /superagent_dispatch/);
});

test('built client bundle registers settings.section and settings.section.icon for corilo-superagent', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.ok(
    pkg.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-settings-general'),
    'package.json dsh.client.inject must include @deepseek-ai/dsh-client-ui-settings-general',
  );

  const bundle = readFileSync(join(root, 'src/client/index.js'), 'utf8');
  assert.match(bundle, /settings\.section/);
  assert.match(bundle, /settings\.section\.icon/);
  assert.match(bundle, /corilo-superagent/);
  assert.match(bundle, /settings\.navTitle/);
  assert.match(bundle, /team\/status/);
  assert.match(bundle, /team\/toggle/);
});
