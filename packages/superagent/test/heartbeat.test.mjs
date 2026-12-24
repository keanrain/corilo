import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Tools from '@deepseek-ai/dsh-tools';
import { SessionDataService } from '@deepseek-ai/dsh-session-data';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import { NativeToolRegistry, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline';
import { SuperagentStore } from '../src/host/store.js';
import { SuperagentRuntime } from '../src/host/runtime.js';
import { registerSuperagentApi } from '../src/host/api.js';
import { PLAYBOOKS } from '../src/host/playbooks.js';
import { evaluateHeartbeatWorthiness } from '../src/host/decision-service.js';
import * as superagent from '../src/host/index.js';

test('heartbeatMuteValve defaults to false, validates booleans, and persists across reopen without overwriting runtime toggle', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-hb-'));
  const dbPath = join(dir, 'superagent.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const s1 = new SuperagentStore(dbPath);
  assert.equal(s1.isHeartbeatMuteValveEnabled(), false);
  assert.equal(s1.getSettings().heartbeatMuteValve, false);
  assert.throws(() => s1.setHeartbeatMuteValve('true'), { status: 400 });
  s1.setHeartbeatMuteValve(true);
  assert.equal(s1.isHeartbeatMuteValveEnabled(), true);
  s1.close();

  // Reopening with default heartbeatMuteValve=false must preserve the user's saved runtime toggle.
  const s2 = new SuperagentStore(dbPath, { heartbeatMuteValve: false });
  assert.equal(s2.isHeartbeatMuteValveEnabled(), true);
  assert.equal(s2.getSettings().heartbeatMuteValve, true);
  s2.close();
});

test('heartbeat mute valve deterministic Layer-0 rules and manual run bypass', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-hb-rt-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const store = new SuperagentStore(':memory:');
  const fakeSchedule = {
    async catalog() { return []; },
    async run({ id }) { return { id, triggered: true }; },
  };
  const runtime = new SuperagentRuntime({ schedule: fakeSchedule }, store, { dataRoot: dir, pollIntervalMs: 60_000 });
  t.after(() => { runtime.stop(); store.close(); });

  // 1. Valve disabled -> always wake
  const offRes = await runtime.checkHeartbeat({ scheduleKey: 'daily-briefing' });
  assert.equal(offRes.muted, false);
  assert.equal(offRes.action, 'wake');
  assert.equal(offRes.reason, 'valve_disabled');

  // Enable valve via settings API contract
  store.updateSettings({ heartbeatMuteValve: true });

  // 2. First check on a fresh schedule key establishes baseline -> wake
  const baseRes = await runtime.checkHeartbeat({ scheduleKey: 'weekly-review' });
  assert.equal(baseRes.muted, false);
  assert.equal(baseRes.reason, 'initial_baseline');

  // 3. No changes, no attention, no due items -> mute
  const muteRes = await runtime.checkHeartbeat({ scheduleKey: 'weekly-review' });
  assert.equal(muteRes.muted, true);
  assert.equal(muteRes.action, 'mute');
  assert.equal(muteRes.reason, 'no_substantive_change');
  assert.equal(muteRes.stats.mutedCount, 1);

  // 4. force: true bypasses mute
  const forced = await runtime.checkHeartbeat({ scheduleKey: 'weekly-review', force: true });
  assert.equal(forced.muted, false);
  assert.equal(forced.reason, 'forced');

  // 5. Due todos / overdue todos / due reviews wake immediately
  const due = await runtime.checkHeartbeat({ scheduleKey: 'weekly-review', dueTodos: 1 });
  assert.equal(due.muted, false);
  assert.equal(due.reason, 'due_items');
  const overdue = await runtime.checkHeartbeat({ scheduleKey: 'weekly-review', overdueTodos: 2 });
  assert.equal(overdue.muted, false);
  assert.equal(overdue.reason, 'due_items');
  const review = await runtime.checkHeartbeat({ scheduleKey: 'weekly-review', dueReviews: 1 });
  assert.equal(review.muted, false);
  assert.equal(review.reason, 'due_items');

  // 6. Manual runScheduleNow() bypasses mute once
  await runtime.runScheduleNow('sched-1');
  const manual = await runtime.checkHeartbeat({ scheduleKey: 'weekly-review' });
  assert.equal(manual.muted, false);
  assert.equal(manual.reason, 'manual_run');

  // Next check without manual bypass mutes again
  const muteAgain = await runtime.checkHeartbeat({ scheduleKey: 'weekly-review' });
  assert.equal(muteAgain.muted, true);
  assert.equal(muteAgain.reason, 'no_substantive_change');

  // 7. Waiting human / failed task wakes immediately
  const task = store.createTask({ cwd: dir, title: 'Needs decision', brief: 'check' });
  store.recordReport(task.id, { kind: 'blocked', summary: 'need choice', humanAction: 'pick A or B', options: ['A', 'B'] });
  const inboxRes = await runtime.checkHeartbeat({ scheduleKey: 'weekly-review' });
  assert.equal(inboxRes.muted, false);
  assert.equal(inboxRes.reason, 'inbox_attention');

  // Invalid counts rejected
  await assert.rejects(() => runtime.checkHeartbeat({ dueTodos: -1 }), { status: 400 });
});

test('soft-only diff consults opt-in evaluateHeartbeatWorthiness and fails open on error/timeout', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-hb-dec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const store = new SuperagentStore(':memory:', { heartbeatMuteValve: true });
  const runtime = new SuperagentRuntime({}, store, {
    dataRoot: dir,
    pollIntervalMs: 60_000,
    useDecisions: true,
    decisionTimeoutMs: 500,
  });
  t.after(() => { runtime.stop(); store.close(); });

  let lastInput = null;
  let nextNoul = 0.1;
  let shouldFail = false;
  const service = {
    async decide(req) {
      lastInput = JSON.parse(req.input);
      if (shouldFail) throw new Error('upstream boom SECRET_MEM_TEXT');
      return { answers: { worth_notifying: { noul: nextNoul, confidence: 0.9 } } };
    },
  };
  runtime.setDecisionService(service);

  // Baseline
  await runtime.checkHeartbeat({ scheduleKey: 'daily-briefing' });

  // Soft-only change (goal update) + low noul -> mute (decision_low_signal)
  const secretNote = 'PRIVATE_GOAL_SECRET_123';
  store.saveGoal({ title: secretNote, note: 'private body' });
  const lowSignal = await runtime.checkHeartbeat({ scheduleKey: 'daily-briefing' });
  assert.equal(lowSignal.muted, true);
  assert.equal(lowSignal.reason, 'decision_low_signal');
  assert.equal(lowSignal.decision.prob, 0.1);
  assert.deepEqual(lastInput.changedFields, ['goals']);
  assert.ok(!JSON.stringify(lastInput).includes(secretNote), 'must never send goal titles/body text to decision service');

  // Soft-only change + high noul -> wake
  nextNoul = 0.72;
  store.saveGoal({ title: 'Second goal' });
  const highSignal = await runtime.checkHeartbeat({ scheduleKey: 'daily-briefing' });
  assert.equal(highSignal.muted, false);
  assert.equal(highSignal.reason, 'state_changed');
  assert.equal(highSignal.decision.prob, 0.72);

  // Decision service error -> fail open to wake
  shouldFail = true;
  store.saveGoal({ title: 'Third goal' });
  const failOpen = await runtime.checkHeartbeat({ scheduleKey: 'daily-briefing' });
  assert.equal(failOpen.muted, false);
  assert.equal(failOpen.reason, 'state_changed');

  // Direct helper disabled check
  assert.equal(await evaluateHeartbeatWorthiness({
    scheduleKey: 'x',
    changedFields: ['goals'],
    summary: { goalsCount: 1 },
    config: { enabled: false },
    service,
  }), null);
});

test('real Cordis pipeline exposes superagent_heartbeat_check, settings/update toggles valve, and playbooks instruct mute check', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-hb-cordis-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  const routes = new Map();
  ctx.provide('connection');
  ctx.set('connection', { fetch: { register(def) { routes.set(def.path, def); return () => routes.delete(def.path); } } });

  await ctx.plugin(superagent, { root: dir, heartbeatMuteValve: false });

  const callApi = async (name, body = {}) => {
    const req = new Request(`http://localhost/api/corilo-superagent/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return (await routes.get(`/api/corilo-superagent/${name}`).fetch(req)).json();
  };

  // Toggle check starts OFF: create coordinator agent first to verify live visibility switching without restart
  const before = await callApi('overview');
  assert.equal(before.value.settings.heartbeatMuteValve, false);
  assert.equal(before.value.heartbeat.enabled, false);

  const agentCtx = new Context();
  await agentCtx.plugin(SessionDataService);
  await agentCtx.plugin(SessionProjections);
  await agentCtx.plugin(SystemPrompt);
  await agentCtx.plugin(Tools);
  agentCtx.tools.setRoot(new NativeToolRegistry());
  const master = { id: 'sess-hb-main', ctx: agentCtx, cwd: dir, meta: { agentPreset: 'superagent-coordinator' } };
  ctx.emit('agent/created', { agent: master });

  const pipeline = new ToolExecutionPipeline(agentCtx, agentCtx.tools);
  const callTool = async (args) => {
    const prepared = await pipeline.prepare({ callId: 'hb-1', name: 'superagent_heartbeat_check', arguments: args, agent: master, signal: new AbortController().signal });
    const dispatched = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
    return pipeline.complete(prepared.exec, dispatched);
  };
  const masterPromptText = async () => {
    const assembled = await agentCtx.systemPrompt.assemble();
    return assembled.sections.map((s) => s.text).join('\n');
  };

  // While OFF: tool is hidden from master registry and omitted from system prompt
  assert.ok(!agentCtx.tools.getAll(master).some((tool) => tool.name === 'superagent_heartbeat_check'));
  assert.ok(!(await masterPromptText()).includes('superagent_heartbeat_check'));
  const whileOff = await callTool({ schedule_key: 'daily-briefing' });
  assert.equal(whileOff.isError, true);

  // Toggle ON via HTTP API without restarting or recreating the agent
  const toggled = await callApi('settings/update', { heartbeatMuteValve: true });
  assert.equal(toggled.ok, true);
  assert.equal(toggled.value.heartbeatMuteValve, true);
  assert.ok(agentCtx.tools.getAll(master).some((tool) => tool.name === 'superagent_heartbeat_check'));
  assert.ok((await masterPromptText()).includes('superagent_heartbeat_check'));

  const first = await callTool({ schedule_key: 'daily-briefing' });
  assert.equal(first.isError, false, JSON.stringify(first));
  assert.equal(first.value.reason, 'initial_baseline');

  const second = await callTool({ schedule_key: 'daily-briefing' });
  assert.equal(second.isError, false);
  assert.equal(second.value.muted, true);
  assert.equal(second.value.action, 'mute');

  const after = await callApi('overview');
  assert.equal(after.value.heartbeat.enabled, true);
  assert.equal(after.value.heartbeat.totalChecks, 2);
  assert.equal(after.value.heartbeat.mutedCount, 1);

  // Toggle OFF again: tool and prompt section disappear live
  const toggledOff = await callApi('settings/update', { heartbeatMuteValve: false });
  assert.equal(toggledOff.ok, true);
  assert.equal(toggledOff.value.heartbeatMuteValve, false);
  assert.ok(!agentCtx.tools.getAll(master).some((tool) => tool.name === 'superagent_heartbeat_check'));
  assert.ok(!(await masterPromptText()).includes('superagent_heartbeat_check'));

  // Verify playbooks guard superagent_heartbeat_check conditionally
  for (const id of ['daily-briefing', 'weekly-review']) {
    const pb = PLAYBOOKS.find(p => p.id === id);
    assert.ok(pb);
    assert.match(pb.buildPrompt({ locale: 'zh' }), /若当前会话已启用 `superagent_heartbeat_check`/);
    assert.match(pb.buildPrompt({ locale: 'en' }), /If `superagent_heartbeat_check` is available/);
  }
  const weekly = PLAYBOOKS.find(p => p.id === 'weekly-review');
  assert.match(weekly.buildPrompt({ locale: 'zh' }), /corilo_notes_promote_draft/);
  assert.match(weekly.buildPrompt({ locale: 'en' }), /corilo_notes_promote_draft/);

  // Verify Wave 3 hostWatch HTTP API updates and overview payload
  const hwBefore = await callApi('overview');
  assert.equal(hwBefore.value.settings.heartbeatHostWatch, false);
  assert.equal(hwBefore.value.settings.heartbeatPollMinutes, 15);
  assert.equal(hwBefore.value.heartbeat.hostWatch.enabled, false);
  assert.equal(hwBefore.value.heartbeat.hostWatch.pollMinutes, 15);

  const hwOn = await callApi('settings/update', { heartbeatHostWatch: true, heartbeatPollMinutes: 10 });
  assert.equal(hwOn.ok, true);
  assert.equal(hwOn.value.heartbeatHostWatch, true);
  assert.equal(hwOn.value.heartbeatPollMinutes, 10);

  const hwAfter = await callApi('overview');
  assert.equal(hwAfter.value.heartbeat.hostWatch.enabled, true);
  assert.equal(hwAfter.value.heartbeat.hostWatch.pollMinutes, 10);
});

test('master prompt omits superagent_heartbeat_check when scope.tools.include is unavailable', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-hb-noinc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const store = new SuperagentStore(':memory:', { heartbeatMuteValve: true });
  const runtime = new SuperagentRuntime({}, store, { dataRoot: dir, pollIntervalMs: 60_000 });
  t.after(() => { runtime.stop(); store.close(); });

  let promptFn = null;
  const fakeAgent = {
    id: 'sess-no-include',
    ctx: {
      tools: { register: () => () => {} },
      systemPrompt: { section: (def) => { promptFn = def.text; return () => {}; } },
    },
    meta: { agentPreset: 'superagent-coordinator' },
    session: { header: {} },
  };
  assert.equal(runtime.decorateAgent(fakeAgent), true);
  assert.equal(typeof promptFn, 'function');
  assert.ok(!promptFn().includes('superagent_heartbeat_check'));
});

test('heartbeatHostWatch and heartbeatPollMinutes persist across reopen and enforce strict number validation', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-hw-store-'));
  const dbPath = join(dir, 'superagent.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const s1 = new SuperagentStore(dbPath);
  assert.equal(s1.isHeartbeatHostWatchEnabled(), false);
  assert.equal(s1.getHeartbeatPollMinutes(), 15);
  assert.throws(() => s1.setHeartbeatHostWatch('yes'), { status: 400 });
  assert.throws(() => s1.setHeartbeatPollMinutes(0), { status: 400 });
  assert.throws(() => s1.setHeartbeatPollMinutes(1441), { status: 400 });
  assert.throws(() => s1.setHeartbeatPollMinutes(true), { status: 400 });
  assert.throws(() => s1.setHeartbeatPollMinutes('15'), { status: 400 });
  s1.setHeartbeatHostWatch(true);
  s1.setHeartbeatPollMinutes(25);
  s1.close();

  const s2 = new SuperagentStore(dbPath, { heartbeatHostWatch: false, heartbeatPollMinutes: 5 });
  assert.equal(s2.isHeartbeatHostWatchEnabled(), true);
  assert.equal(s2.getHeartbeatPollMinutes(), 25);
  s2.close();

  // Non-number initMeta seed falls back cleanly to 15.
  const s3 = new SuperagentStore(':memory:', { heartbeatPollMinutes: '30' });
  assert.equal(s3.getHeartbeatPollMinutes(), 15);
  s3.close();
});

test('runHostPerceptionTick uses sessionController.prompt only, ignores worker updatedAt churn, throttles inbox reminders, and handles delivery errors', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-hw-tick-'));
  const dbPath = join(dir, 'superagent.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const store = new SuperagentStore(dbPath);
  store.setMasterSessionId('sess-master-hw');

  const submissions = [];
  const prompts = [];
  const warnings = [];
  let promptError = null;
  const fakeCtx = {
    logger: () => ({ warn: (msg) => warnings.push(msg), info: () => {}, debug: () => {} }),
    schedule: {
      async catalog() {
        return [{
          id: 'sched-daily',
          title: 'Daily Briefing',
          prompt: '[Playbook:daily-briefing]',
          status: 'active',
          target: { kind: 'session', sessionId: 'sess-master-hw' },
        }];
      },
      async submit(id, candidate) {
        submissions.push({ id, candidate });
        throw new Error('must never hijack dsh-schedule.submit');
      },
    },
    sessionController: {
      async resolveAgent(id) {
        return id === 'sess-master-hw'
          ? { agent: { id, ctx: { tools: { register: () => () => {} }, systemPrompt: { section: () => () => {} } }, session: { header: {} } } }
          : { error: { code: 'session/not-found' } };
      },
      async create() { throw new Error('must never auto-create a session'); },
      async prompt(req) {
        if (promptError) throw promptError;
        prompts.push(req);
        return { accepted: true };
      },
    },
  };

  const runtime = new SuperagentRuntime(fakeCtx, store, {
    dataRoot: dir,
    pollIntervalMs: 60_000,
    hostWatchCooldownMs: 60_000,
    hostWatchInboxReminderMs: 4 * 3600_000,
    useDecisions: true,
    decisionTimeoutMs: 500,
  });
  t.after(() => { runtime.stop(); store.close(); });

  const nextNoul = 0.05;
  runtime.setDecisionService({
    async decide() {
      return { answers: { worth_notifying: { noul: nextNoul, confidence: 0.9 } } };
    },
  });

  const t0 = 1_000_000;

  // 1. Disabled -> skip without recording
  assert.deepEqual(await runtime.runHostPerceptionTick({ nowMs: t0 }), { woke: false, skipped: true, reason: 'disabled' });
  assert.equal(store.getHostWatchStats().totalTicks, 0);

  // 2. Enable while paused -> skip without recording
  store.updateSettings({ heartbeatHostWatch: true, paused: true });
  assert.deepEqual(await runtime.runHostPerceptionTick({ nowMs: t0 }), { woke: false, skipped: true, reason: 'paused' });
  store.updateSettings({ paused: false });

  // 3. First tick establishes baseline (zero wake)
  const baseline = await runtime.runHostPerceptionTick({ nowMs: t0 });
  assert.equal(baseline.woke, false);
  assert.equal(baseline.reason, 'baseline_established');
  assert.equal(prompts.length, 0);

  // 4. Unchanged state -> zero wake
  const silent = await runtime.runHostPerceptionTick({ nowMs: t0 + 1_000 });
  assert.equal(silent.woke, false);
  assert.equal(silent.reason, 'silent_no_change');
  assert.equal(store.getHostWatchStats().silentTicks, 2);

  // 5. Soft-only change with low signal -> zero wake via opt-in decisions
  const secretGoal = 'SECRET_GOAL_TEXT_SHOULD_NOT_LEAK';
  store.saveGoal({ title: secretGoal, note: 'private' });
  const lowSignal = await runtime.runHostPerceptionTick({ nowMs: t0 + 2_000 });
  assert.equal(lowSignal.woke, false);
  assert.equal(lowSignal.reason, 'decision_low_signal');
  assert.equal(prompts.length, 0);

  // 6. Delivery error on Path B -> does not advance snapshot and sanitizes warning log
  const task1 = store.createTask({ cwd: dir, title: 'SECRET_TASK_TITLE_XYZ', brief: 'check' });
  promptError = Object.assign(new Error('prompt boom SECRET_PROMPT_ERR'), { code: 'PROMPT_DOWN' });
  const failedDelivery = await runtime.runHostPerceptionTick({ nowMs: t0 + 3_000 });
  assert.equal(failedDelivery.woke, false);
  assert.equal(failedDelivery.reason, 'delivery_error');
  assert.equal(submissions.length, 0);
  assert.ok(warnings.some((w) => w.includes('PROMPT_DOWN') && !w.includes('SECRET_PROMPT_ERR')));
  promptError = null;

  // 7. Retry after delivery error -> wakes via sessionController.prompt ONLY (never schedule.submit)
  const wokePrompt = await runtime.runHostPerceptionTick({ nowMs: t0 + 4_000 });
  assert.equal(wokePrompt.woke, true);
  assert.equal(wokePrompt.delivery, 'session_prompt');
  assert.equal(wokePrompt.reason, 'state_changed');
  assert.equal(submissions.length, 0, 'must never call schedule.submit');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].sessionId, 'sess-master-hw');
  assert.equal(prompts[0].mode, 'queue');
  const obsText = prompts[0].content[0].text;
  assert.ok(obsText.includes('superagent_list'));
  assert.ok(!obsText.includes('superagent_status'));
  assert.ok(!obsText.includes(secretGoal));
  assert.ok(!obsText.includes('SECRET_TASK_TITLE_XYZ'));

  // 8. Active worker updated_at churn (recordUsage / nudges / retries) must NOT wake either checkHeartbeat or Host Watch
  store.markTaskLaunching(task1.id, 'worker-1', { parentSessionId: 'sess-master-hw' });
  // Status transition queued -> running DOES change active snapshot; advance past cooldown to capture baseline with running task
  const wokeRunning = await runtime.runHostPerceptionTick({ nowMs: t0 + 70_000 });
  assert.equal(wokeRunning.woke, true);
  assert.equal(prompts.length, 2);

  // Establish mute-valve baseline while running
  store.updateSettings({ heartbeatMuteValve: true });
  const hbBase = await runtime.checkHeartbeat({ scheduleKey: 'daily-briefing' });
  assert.equal(hbBase.reason, 'initial_baseline');

  // Mutate updated_at via usage, idle nudges, and transient retries
  store.recordUsage(task1.id, { inputTokens: 100, outputTokens: 50, turns: 1 });
  store.incrementIdleNudges(task1.id);
  store.incrementTransientRetries(task1.id);

  const hwAfterChurn = await runtime.runHostPerceptionTick({ nowMs: t0 + 140_000 });
  assert.equal(hwAfterChurn.woke, false);
  assert.equal(hwAfterChurn.reason, 'silent_no_change');
  const hbAfterChurn = await runtime.checkHeartbeat({ scheduleKey: 'daily-briefing' });
  assert.equal(hbAfterChurn.muted, true);
  assert.equal(hbAfterChurn.reason, 'no_substantive_change');

  // 9. Status transition running -> blocked (new inbox item) bypasses cooldown immediately
  store.recordReport(task1.id, { kind: 'blocked', summary: 'need choice', humanAction: 'pick A or B', options: ['A', 'B'] });
  const inboxWake = await runtime.runHostPerceptionTick({ nowMs: t0 + 141_000 });
  assert.equal(inboxWake.woke, true);
  assert.equal(inboxWake.reason, 'inbox_attention');
  assert.equal(prompts.length, 3);

  // 10. Unchanged inbox stays quiet under reminder cooldown, including across a restarted runtime on same DB
  const cooledInbox = await runtime.runHostPerceptionTick({ nowMs: t0 + 200_000 });
  assert.equal(cooledInbox.woke, false);
  assert.equal(cooledInbox.reason, 'inbox_reminder_cooldown');

  const restartedRuntime = new SuperagentRuntime(fakeCtx, store, {
    dataRoot: dir,
    pollIntervalMs: 60_000,
    hostWatchCooldownMs: 60_000,
    hostWatchInboxReminderMs: 4 * 3600_000,
  });
  t.after(() => restartedRuntime.stop());
  const cooledAfterRestart = await restartedRuntime.runHostPerceptionTick({ nowMs: t0 + 300_000 });
  assert.equal(cooledAfterRestart.woke, false);
  assert.equal(cooledAfterRestart.reason, 'inbox_reminder_cooldown');

  // After reminder window elapses, unchanged inbox reminds once again
  const reminded = await restartedRuntime.runHostPerceptionTick({ nowMs: t0 + 141_000 + 4 * 3600_000 });
  assert.equal(reminded.woke, true);
  assert.equal(reminded.reason, 'inbox_attention');
  assert.equal(prompts.length, 4);

  // 11. Unbound master session -> no_target, never creates a session
  const orphanStore = new SuperagentStore(':memory:', { heartbeatHostWatch: true });
  const orphanRuntime = new SuperagentRuntime(fakeCtx, orphanStore, { dataRoot: dir, pollIntervalMs: 60_000 });
  t.after(() => { orphanRuntime.stop(); orphanStore.close(); });
  await orphanRuntime.runHostPerceptionTick({ nowMs: t0 });
  orphanStore.createTask({ cwd: dir, title: 'Orphan task', brief: 'check' });
  const noTarget = await orphanRuntime.runHostPerceptionTick({ nowMs: t0 + 10_000 });
  assert.equal(noTarget.woke, false);
  assert.equal(noTarget.reason, 'no_target');
});

test('hostWatch timer lifecycle defers creation until start(), preserves timer on unchanged saves, replaces on interval change, and catches tick errors', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'corilo-sa-hw-timer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const store = new SuperagentStore(':memory:');
  const warnings = [];
  const runtime = new SuperagentRuntime(
    { get: () => null, logger: () => ({ warn: (msg) => warnings.push(msg), info: () => {}, debug: () => {} }) },
    store,
    { dataRoot: dir, pollIntervalMs: 60_000 },
  );
  t.after(() => { runtime.stop(); store.close(); });

  // Updating settings before start() must not spawn a timer.
  runtime.updateSettings({ heartbeatHostWatch: true, heartbeatPollMinutes: 10 });
  assert.equal(runtime.hostWatchTimer, null);

  runtime.start();
  const timer1 = runtime.hostWatchTimer;
  assert.ok(timer1);
  assert.equal(runtime.hostWatchIntervalMs, 10 * 60_000);

  // Saving unrelated settings or the same poll interval keeps the exact timer handle.
  runtime.updateSettings({ customPrompt: 'hello' });
  assert.equal(runtime.hostWatchTimer, timer1);
  runtime.updateSettings({ heartbeatPollMinutes: 10 });
  assert.equal(runtime.hostWatchTimer, timer1);

  // Changing heartbeatPollMinutes replaces the timer handle.
  runtime.updateSettings({ heartbeatPollMinutes: 20 });
  const timer2 = runtime.hostWatchTimer;
  assert.ok(timer2);
  assert.notEqual(timer2, timer1);
  assert.equal(runtime.hostWatchIntervalMs, 20 * 60_000);

  // Timer callback rejects -> caught cleanly, logged, and recorded as error tick without crashing.
  const origTick = runtime.runHostPerceptionTick;
  let handled = false;
  runtime.runHostPerceptionTick = async () => {
    handled = true;
    throw Object.assign(new Error('timer boom'), { code: 'TICK_BOOM' });
  };
  const savedSetInterval = globalThis.setInterval;
  let capturedCb = null;
  globalThis.setInterval = (fn, ms) => {
    capturedCb = fn;
    return savedSetInterval(() => {}, ms);
  };
  try {
    runtime.updateSettings({ heartbeatPollMinutes: 25 });
  } finally {
    globalThis.setInterval = savedSetInterval;
  }
  assert.equal(typeof capturedCb, 'function');
  capturedCb();
  await new Promise((resolve) => setTimeout(resolve, 20));
  runtime.runHostPerceptionTick = origTick;
  assert.equal(handled, true);
  assert.ok(warnings.some((w) => w.includes('TICK_BOOM')));
  assert.equal(store.getHostWatchStats().lastReason, 'error');

  // Disabling or stopping clears the timer.
  runtime.updateSettings({ heartbeatHostWatch: false });
  assert.equal(runtime.hostWatchTimer, null);
  runtime.updateSettings({ heartbeatHostWatch: true });
  assert.ok(runtime.hostWatchTimer);
  runtime.stop();
  assert.equal(runtime.hostWatchTimer, null);
  assert.equal(runtime.hostWatchIntervalMs, null);
});

test('heartbeat_snapshot keys are bounded to 64 preserving default/host-watch and cleaned up on deleteSchedule', async (t) => {
  const store = new SuperagentStore(':memory:');
  const deleted = [];
  const runtime = new SuperagentRuntime({
    get: (key) => key === 'schedule' ? {
      async edit(req) {
        deleted.push(req);
        return { id: req.id, deleted: true };
      },
    } : null,
  }, store, { pollIntervalMs: 60_000 });
  t.after(() => { runtime.stop(); store.close(); });

  const base = Date.parse('2026-12-01T00:00:00.000Z');
  store.setHeartbeatSnapshot('default', { digest: 'd', capturedAt: new Date(base).toISOString() });
  store.setHeartbeatSnapshot('host-watch', { digest: 'h', capturedAt: new Date(base + 1).toISOString() });
  for (let i = 0; i < 70; i++) {
    store.setHeartbeatSnapshot(`sched-${String(i).padStart(2, '0')}`, {
      digest: `x-${i}`,
      capturedAt: new Date(base + 1000 * (i + 1)).toISOString(),
    });
  }

  const keys = store.db.prepare("SELECT key FROM meta WHERE key LIKE 'heartbeat_snapshot:%'").all().map((r) => r.key);
  assert.equal(keys.length, 64);
  assert.ok(keys.includes('heartbeat_snapshot:default'));
  assert.ok(keys.includes('heartbeat_snapshot:host-watch'));
  assert.ok(!keys.includes('heartbeat_snapshot:sched-00'), 'oldest non-protected snapshot must be pruned');
  assert.ok(keys.includes('heartbeat_snapshot:sched-69'), 'newest snapshot must remain');

  await runtime.deleteSchedule('sched-69');
  assert.equal(deleted.length, 1);
  assert.equal(store.getHeartbeatSnapshot('sched-69'), null);
});

