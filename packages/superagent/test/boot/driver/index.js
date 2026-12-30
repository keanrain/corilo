import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export const name = 'sa-driver';
export const inject = ['agentDefaultModel', 'agents', 'agentPresets', 'schedule', 'workspaceRegistry'];

export function apply(ctx) {
  const exit = ctx.get('appExit');
  const sel = ctx.get('agentDefaultModel').currentSelection();
  const managed = new Map();

  // Provide a minimal sessionController bridge over real headless DSH agents + presets.
  ctx.provide('sessionController');
  ctx.set('sessionController', {
    async modelCatalog() {
      return {
        default: sel,
        routableProviders: [sel.provider],
        groups: [{ id: sel.provider, name: sel.provider, models: [{ id: sel.model, name: sel.model }] }],
        failures: [],
      };
    },
    async create(req = {}) {
      const presets = ctx.get('agentPresets');
      const presetId = req.agentPreset || (await presets.resolve(undefined)).id;
      const sessionId = req.sessionId || `sess-${randomUUID().slice(0, 8)}`;
      const handle = await ctx.get('agents').create({
        sessionId,
        meta: { cwd: req.cwd || process.cwd(), agentPreset: presetId },
        agentOptions: { provider: sel.provider, model: sel.model },
        setup: async (agentCtx) => {
          await presets.mount(agentCtx, presetId);
        },
      });
      managed.set(sessionId, handle.agent);
      // Only the creator owns the Agent handle. DSH releases its own subagents.
      ctx.on('workspace/session-stop', async ({ sessionIds }) => {
        if (!sessionIds.includes(sessionId)) return;
        managed.delete(sessionId);
        await handle.dispose();
      });
      return { sessionId };
    },
    async resolveAgent(sessionId) {
      const agent = managed.get(sessionId);
      if (!agent) return { error: { code: 'session/not-found', message: 'not found' } };
      return { agent };
    },
    async rename({ sessionId, title }) {
      return { sessionId, title };
    },
    async selectModel() {
      return { selected: sel };
    },
    async prompt(req) {
      const agent = managed.get(req.sessionId);
      if (!agent) throw new Error(`Agent missing for ${req.sessionId}`);
      agent.followup({ role: 'user', content: req.content, source: { kind: 'user' } });
      return { accepted: true };
    },
    cancel({ sessionId }) {
      const agent = managed.get(sessionId);
      agent?.interrupt?.();
      return { cancelled: true };
    },
  });

  ctx.on('schedule/resolve-agent', async (sessionId, next) => (managed.get(sessionId) ?? next()));

  (async () => {
    await ctx.get('loader')?.await();
    const presets = ctx.get('agentPresets');

    // 1. Verify all 3 Superagent presets resolve cleanly and inspect tool permissions
    for (const id of ['superagent-coordinator', 'superagent-worker', 'superagent-researcher']) {
      const resolved = await presets.resolve(id);
      assert.equal(resolved.id, id, `preset ${id} must resolve`);
      assert.equal(resolved.broken, undefined, `preset ${id} must not be broken: ${resolved.broken}`);
    }
    const roster = await presets.remoteExportList();
    const visibleIds = roster.presets.map((p) => p.id);
    assert.ok(visibleIds.includes('superagent-coordinator'), 'coordinator must stay selectable in preset picker');
    assert.ok(!visibleIds.includes('superagent-worker'), 'worker preset must be hidden from user picker');
    assert.ok(!visibleIds.includes('superagent-researcher'), 'researcher preset must be hidden from user picker');
    assert.equal(roster.unavailable?.['superagent-worker']?.id, 'superagent-worker');
    assert.equal(roster.unavailable?.['superagent-researcher']?.id, 'superagent-researcher');
    const auxModel = ctx.get('auxiliaryModel');
    assert.ok(auxModel?.list?.().some((t) => t.id === 'corilo-superagent-decisions'), 'superagent auxiliary-model slot must be registered');
    console.error('[sa-driver] all 3 superagent presets resolved');

    // Probe researcher preset to confirm read-only toolset and progress-updates plugin
    const probeResearcher = await ctx.get('sessionController').create({ agentPreset: 'superagent-researcher', cwd: process.cwd() });
    const researcherAgent = managed.get(probeResearcher.sessionId);
    const researcherTools = researcherAgent.ctx.tools.getAll(researcherAgent).map((t) => t.name);
    assert.ok(!researcherTools.includes('write'), 'researcher must lack write tool');
    assert.ok(!researcherTools.includes('edit'), 'researcher must lack edit tool');
    assert.ok(!researcherTools.includes('bash'), 'researcher must lack bash tool');
    assert.ok(researcherTools.includes('read') && researcherTools.includes('web_search'), 'researcher has read + web_search');
    const [resComp] = presets.inspectCompositions(researcherAgent.ctx);
    assert.ok(resComp.modules.some((m) => m.moduleName === '@deepseek-ai/dsh-progress-updates'), 'researcher preset must load dsh-progress-updates');
    console.error('[sa-driver] researcher read-only tool isolation verified:', researcherTools.join(','));

    // 2. Drive Main Session (Coordinator -> memory update -> dispatch -> Worker -> superagent_report -> Relay)
    const { sessionId: masterId } = await ctx.get('sessionController').create({
      agentPreset: 'superagent-coordinator',
      cwd: process.cwd(),
    });
    const masterAgent = managed.get(masterId);
    await masterAgent.whenIdle();

    const masterTools = masterAgent.ctx.tools.getAll(masterAgent).map((t) => t.name);
    assert.ok(masterTools.includes('superagent_dispatch'), 'coordinator has superagent_dispatch');
    assert.ok(masterTools.includes('superagent_goals'), 'coordinator has superagent_goals');
    assert.ok(masterTools.includes('superagent_memory_update'), 'coordinator has superagent_memory_update');
    assert.ok(masterTools.includes('schedule_create'), 'coordinator has native schedule_create');

    masterAgent.followup({
      role: 'user',
      content: [{ type: 'text', text: '帮我记住一条偏好并派发一个冒烟检查任务' }],
      source: { kind: 'user' },
    });
    await masterAgent.whenIdle();

    // Poll until native subagent worker finishes and master relay finishes
    const seenWorkerSubagents = new Map();
    const offSubagentStart = ctx.on('subagent/start', (info) => {
      if (info?.parentSessionId === masterId) {
        const live = ctx.get('agents')?.get(info.id);
        seenWorkerSubagents.set(info.id, { info, header: live?.session?.header ?? null });
      }
    });
    try {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const liveWorker = ctx.get('agents')?.list?.().find(
          (a) => a.session?.header?.parentSession === masterId && a.session?.header?.origin === 'subagent',
        );
        if (liveWorker) {
          seenWorkerSubagents.set(liveWorker.id, {
            info: seenWorkerSubagents.get(liveWorker.id)?.info ?? { id: liveWorker.id, parentSessionId: masterId },
            header: liveWorker.session.header,
          });
          await liveWorker.whenIdle();
          await delay(150);
        }
        await masterAgent.whenIdle();
        const masterEvents = Array.from({ length: masterAgent.session.seq }, (_, s) => masterAgent.session.eventAt(s));
        if (masterEvents.some((e) => e?.type === 'user/message' && JSON.stringify(e.data.content).includes('[Superagent Report]'))) {
          break;
        }
        await delay(100);
      }
    } finally {
      offSubagentStart();
    }

    assert.equal(managed.size, 2, 'worker must not be created as a root session via sessionController.create');
    assert.ok(seenWorkerSubagents.size >= 1, 'worker must be launched via DSH native ctx.subagents');
    const [workerSubagent] = [...seenWorkerSubagents.values()];
    assert.equal(workerSubagent.header?.origin, 'subagent', 'worker session header.origin must be subagent');
    assert.equal(workerSubagent.header?.parentSession, masterId, 'worker session header.parentSession must point to masterId');
    assert.equal(workerSubagent.header?.agentPreset, 'superagent-worker');
    const masterCatalog = Array.from({ length: masterAgent.session.seq }, (_, s) => masterAgent.session.eventAt(s))
      .filter((e) => e?.type === 'subagent/catalog');
    assert.ok(masterCatalog.length >= 1, 'master session must record subagent/catalog entry for worker');

    const masterMsgs = Array.from({ length: masterAgent.session.seq }, (_, s) => masterAgent.session.eventAt(s))
      .filter((e) => e?.type === 'user/message')
      .map((e) => JSON.stringify(e.data.content));
    assert.ok(masterMsgs.some((m) => m.includes('[Superagent Report]') && m.includes('done')), 'worker report relayed back to coordinator');
    console.error('[sa-driver] coordinator <-> worker E2E loop passed');

    // 3. Real DSH schedule create/pause/resume/run/delete test
    const schedule = ctx.get('schedule');
    const createdSched = await schedule.create({
      title: 'boot-playbook-check',
      prompt: 'Boot scheduled check prompt',
      timing: { kind: 'after', after_seconds: 60 },
      target: { kind: 'session', sessionId: masterId },
    }, masterId);
    const paused = await schedule.edit({ id: createdSched.id, action: 'update', patch: { active: false } }, masterId);
    assert.equal(paused.status, 'paused');
    const resumed = await schedule.edit({ id: createdSched.id, action: 'update', patch: { active: true } }, masterId);
    assert.equal(resumed.status, 'active');
    const deleted = await schedule.edit({ id: createdSched.id, action: 'delete' }, masterId);
    assert.equal(deleted.deleted, true);
    console.error('[sa-driver] native schedule create/pause/resume/delete passed');

    const removed = await ctx.workspaceRegistry.deleteSession(masterId);
    assert.equal(removed[0], masterId);
    assert.ok(removed.includes(workerSubagent.info.id));
    for (const id of removed) assert.ok(!ctx.agents.get(id));
    console.error('[sa-driver] permanent deletion released the Main and Worker tree');
    const { sessionId: nextId } = await ctx.get('sessionController').create({
      agentPreset: 'superagent-coordinator', cwd: process.cwd(),
    });
    const next = managed.get(nextId);
    await next.whenIdle();
    assert.ok(next.ctx.tools.getAll(next).some(tool => tool.name === 'superagent_dispatch'));
    console.error('[sa-driver] replacement coordinator:', nextId);
    exit(0);
  })().catch((err) => {
    console.error('[sa-driver] FAIL', err);
    exit(1);
  });
}
