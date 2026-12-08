import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export const name = 'sa-driver';
export const inject = ['agentDefaultModel', 'agents', 'agentPresets', 'schedule'];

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
      const { agent } = await ctx.get('agents').create({
        sessionId,
        meta: { cwd: req.cwd || process.cwd(), agentPreset: presetId },
        agentOptions: { provider: sel.provider, model: sel.model },
        setup: async (agentCtx) => {
          await presets.mount(agentCtx, presetId);
        },
      });
      managed.set(sessionId, agent);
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

    // 1. Verify all 4 Superagent presets resolve cleanly and inspect tool permissions
    for (const id of ['superagent-coordinator', 'superagent-worker', 'superagent-researcher', 'superagent-reviewer']) {
      const resolved = await presets.resolve(id);
      assert.equal(resolved.id, id, `preset ${id} must resolve`);
      assert.equal(resolved.broken, undefined, `preset ${id} must not be broken: ${resolved.broken}`);
    }
    console.error('[sa-driver] all 4 superagent presets resolved');

    // Probe researcher preset to confirm read-only toolset
    const probeResearcher = await ctx.get('sessionController').create({ agentPreset: 'superagent-researcher', cwd: process.cwd() });
    const researcherAgent = managed.get(probeResearcher.sessionId);
    const researcherTools = researcherAgent.ctx.tools.definitions(researcherAgent).map((t) => t.name);
    assert.ok(!researcherTools.includes('write'), 'researcher must lack write tool');
    assert.ok(!researcherTools.includes('edit'), 'researcher must lack edit tool');
    assert.ok(!researcherTools.includes('bash'), 'researcher must lack bash tool');
    assert.ok(researcherTools.includes('read') && researcherTools.includes('web_search'), 'researcher has read + web_search');
    console.error('[sa-driver] researcher read-only tool isolation verified:', researcherTools.join(','));

    // 2. Drive Main Session (Coordinator -> memory update -> dispatch -> Worker -> superagent_report -> Relay)
    const { sessionId: masterId } = await ctx.get('sessionController').create({
      agentPreset: 'superagent-coordinator',
      cwd: process.cwd(),
    });
    const masterAgent = managed.get(masterId);
    await masterAgent.whenIdle();

    const masterTools = masterAgent.ctx.tools.definitions(masterAgent).map((t) => t.name);
    assert.ok(masterTools.includes('superagent_dispatch'), 'coordinator has superagent_dispatch');
    assert.ok(masterTools.includes('superagent_memory_update'), 'coordinator has superagent_memory_update');
    assert.ok(masterTools.includes('schedule_create'), 'coordinator has native schedule_create');

    masterAgent.followup({
      role: 'user',
      content: [{ type: 'text', text: '帮我记住一条偏好并派发一个冒烟检查任务' }],
      source: { kind: 'user' },
    });
    await masterAgent.whenIdle();

    // Poll until worker agent finishes and master relay finishes
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const doneWorker = [...managed.entries()].find(([id]) => id !== masterId && id !== probeResearcher.sessionId);
      if (doneWorker) {
        const [, workerAgent] = doneWorker;
        await workerAgent.whenIdle();
        await delay(150);
        await masterAgent.whenIdle();
        const masterEvents = Array.from({ length: masterAgent.session.seq }, (_, s) => masterAgent.session.eventAt(s));
        if (masterEvents.some((e) => e?.type === 'user/message' && JSON.stringify(e.data.content).includes('[Superagent Report]'))) {
          break;
        }
      }
      await delay(100);
    }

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

    exit(0);
  })().catch((err) => {
    console.error('[sa-driver] FAIL', err);
    exit(1);
  });
}
