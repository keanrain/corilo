import test from 'node:test';
import assert from 'node:assert/strict';
import { SuperagentStore } from '../src/host/store.js';
import { SuperagentRuntime } from '../src/host/runtime.js';
import {
  SUPERAGENT_DECISION_ACTION,
  decisionDetailsSchema,
  registerSuperagentActionCards,
} from '../src/host/action-cards.js';

test('decisionDetailsSchema validates superagent_decision proposal details strictly', () => {
  const valid = decisionDetailsSchema.safeParse({
    taskId: ' sa-abc123 ',
    prompt: ' Which approach? ',
    options: ['Option A', ' Option B '],
    allowCustom: false,
  });
  assert.equal(valid.success, true);
  assert.deepEqual(valid.data, {
    taskId: 'sa-abc123',
    prompt: 'Which approach?',
    options: ['Option A', 'Option B'],
    allowCustom: false,
  });

  const defaultAllowCustom = decisionDetailsSchema.safeParse({
    taskId: 'sa-1',
    options: ['Proceed'],
  });
  assert.equal(defaultAllowCustom.success, true);
  assert.equal(defaultAllowCustom.data.allowCustom, true);

  assert.equal(decisionDetailsSchema.safeParse(null).success, false);
  assert.equal(decisionDetailsSchema.safeParse({ taskId: '', options: ['A'] }).success, false);
  assert.equal(decisionDetailsSchema.safeParse({ taskId: 'sa-1', options: [] }).success, false);
  assert.equal(
    decisionDetailsSchema.safeParse({ taskId: 'sa-1', options: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] }).success,
    false,
  );
  assert.equal(decisionDetailsSchema.safeParse({ taskId: 'sa-1', options: ['ok', '   '] }).success, false);
  assert.equal(decisionDetailsSchema.safeParse({ taskId: 'sa-1', options: ['ok'], allowCustom: 'yes' }).success, false);
});

test('superagent_decision action card settles waiting_human -> running, records decision, refuses invalid states, and disposes cleanly', async (t) => {
  const store = new SuperagentStore(':memory:');
  const registered = new Map();
  const recorded = [];
  const recordedByCard = new Map();
  const effects = [];

  const fakeActionCards = {
    register(kind) {
      registered.set(kind.action, kind);
      return () => registered.delete(kind.action);
    },
    record(agent, decision) {
      recorded.push({ agent, decision });
      recordedByCard.set(decision.cardId, decision);
    },
    view() {
      return { decisions: Object.fromEntries(recordedByCard.entries()) };
    },
  };

  const fakeCtx = {
    get: () => null,
    inject(deps, fn) {
      if (deps.includes('actionCards')) {
        fn({
          actionCards: fakeActionCards,
          effect(cb) {
            const dispose = cb();
            if (typeof dispose === 'function') effects.push(dispose);
          },
        });
      }
    },
  };

  const runtime = new SuperagentRuntime(fakeCtx, store, { dataRoot: ':memory:', pollIntervalMs: 60_000 });
  t.after(() => {
    runtime.stop();
    store.close();
  });

  registerSuperagentActionCards(fakeCtx, runtime);
  const kind = registered.get(SUPERAGENT_DECISION_ACTION);
  assert.ok(kind, 'superagent_decision kind must be registered');
  assert.deepEqual(kind.verbs, { decide: { writes: true } });
  assert.deepEqual(kind.openPhases, ['failed']);
  assert.deepEqual(kind.statusFields, ['taskId', 'choice', 'note', 'taskStatus']);

  const fakeAgent = { id: 'sess-master', session: { id: 'sess-master' } };
  const otherAgent = { id: 'sess-other', session: { id: 'sess-other' } };

  // Unbound master -> unauthorized
  assert.deepEqual(
    await kind.act(
      fakeAgent,
      { cardId: 'card-unauth', action: SUPERAGENT_DECISION_ACTION, details: { taskId: 'sa-1', options: ['Go'] } },
      'decide',
      { choice: 'Go' },
    ),
    { status: 'refused', reason: 'unauthorized' },
  );

  // Bind Master Session; non-master agent is still refused as unauthorized
  store.setMasterSessionId('sess-master');
  assert.deepEqual(
    await kind.act(
      otherAgent,
      { cardId: 'card-other', action: SUPERAGENT_DECISION_ACTION, details: { taskId: 'sa-1', options: ['Go'] } },
      'decide',
      { choice: 'Go' },
    ),
    { status: 'refused', reason: 'unauthorized' },
  );

  // Missing task -> refused not_found
  const missingRes = await kind.act(
    fakeAgent,
    { cardId: 'card-missing', action: SUPERAGENT_DECISION_ACTION, details: { taskId: 'sa-missing', options: ['Go'] } },
    'decide',
    { choice: 'Go' },
  );
  assert.deepEqual(missingRes, { status: 'refused', reason: 'not_found' });

  // Non-waiting task (queued) -> refused not_waiting
  const task = store.createTask({ cwd: process.cwd(), title: 'Decision Task', brief: 'Wait for user choice' });
  const queuedRes = await kind.act(
    fakeAgent,
    { cardId: 'card-queued', action: SUPERAGENT_DECISION_ACTION, details: { taskId: task.id, options: ['Go'] } },
    'decide',
    { choice: 'Go' },
  );
  assert.deepEqual(queuedRes, { status: 'refused', reason: 'not_waiting' });

  // Move task to running -> blocked (waiting_human)
  store.markTaskLaunching(task.id, 'sess-worker-1', { parentSessionId: 'sess-master' });
  store.recordReport(task.id, {
    kind: 'blocked',
    summary: 'Need architecture choice',
    humanAction: 'Pick storage format',
    options: ['SQLite', 'Markdown'],
  });
  assert.equal(runtime.getTask(task.id).status, 'waiting_human');

  // Invalid verb / payload / allowCustom=false choice refused cleanly
  assert.deepEqual(
    await kind.act(fakeAgent, { cardId: 'card-1', details: { taskId: task.id, options: ['SQLite'] } }, 'other', { choice: 'SQLite' }),
    { status: 'refused', reason: 'unsupported_verb' },
  );
  assert.deepEqual(
    await kind.act(fakeAgent, { cardId: 'card-1', details: { taskId: task.id, options: ['SQLite'] } }, 'decide', { choice: '   ' }),
    { status: 'refused', reason: 'invalid_choice' },
  );
  assert.deepEqual(
    await kind.act(
      fakeAgent,
      { cardId: 'card-strict', details: { taskId: task.id, options: ['SQLite', 'Markdown'], allowCustom: false } },
      'decide',
      { choice: 'Postgres' },
    ),
    { status: 'refused', reason: 'invalid_choice' },
  );
  assert.deepEqual(
    await kind.act(fakeAgent, { cardId: 'card-1', details: { taskId: task.id, options: ['SQLite'] } }, 'decide', { choice: 'SQLite', note: 'x'.repeat(2001) }),
    { status: 'refused', reason: 'invalid_note' },
  );

  // Valid decide transitions waiting_human -> running and records decision
  const res = await kind.act(
    fakeAgent,
    { cardId: 'card-ok', action: SUPERAGENT_DECISION_ACTION, details: { taskId: task.id, options: ['SQLite', 'Markdown'], allowCustom: false } },
    'decide',
    { choice: 'SQLite', note: 'Keep WAL mode' },
  );
  assert.equal(res.status, 'settled');
  assert.deepEqual(res.decision, {
    cardId: 'card-ok',
    action: SUPERAGENT_DECISION_ACTION,
    phase: 'decided',
    data: {
      taskId: task.id,
      choice: 'SQLite',
      note: 'Keep WAL mode',
      taskStatus: 'running',
    },
  });
  assert.equal(runtime.getTask(task.id).status, 'running');
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].agent, fakeAgent);
  assert.deepEqual(recorded[0].decision, res.decision);

  // Replay of already-settled card returns existing decision idempotently (even though task is now running)
  const replay = await kind.act(
    fakeAgent,
    { cardId: 'card-ok', action: SUPERAGENT_DECISION_ACTION, details: { taskId: task.id, options: ['SQLite', 'Markdown'] } },
    'decide',
    { choice: 'Markdown' },
  );
  assert.equal(replay.status, 'settled');
  assert.deepEqual(replay.decision, res.decision);
  assert.equal(recorded.length, 1);

  // Runtime decideTask failure settles with phase: 'failed' and error message, allowing retry
  const task2 = store.createTask({ cwd: process.cwd(), title: 'Decision Task 2', brief: 'Test failure handling' });
  store.markTaskLaunching(task2.id, 'sess-worker-2', { parentSessionId: 'sess-master' });
  store.recordReport(task2.id, { kind: 'blocked', summary: 'Blocked', humanAction: 'Pick', options: ['Retry'] });
  const origDecide = runtime.decideTask.bind(runtime);
  runtime.decideTask = async () => { throw new Error('disk busy'); };
  const failRes = await kind.act(
    fakeAgent,
    { cardId: 'card-fail', action: SUPERAGENT_DECISION_ACTION, details: { taskId: task2.id, options: ['Retry'] } },
    'decide',
    { choice: 'Retry' },
  );
  assert.equal(failRes.status, 'settled');
  assert.equal(failRes.decision.phase, 'failed');
  assert.equal(failRes.decision.data.error, 'disk busy');

  // Retrying a failed card is allowed once error clears
  runtime.decideTask = origDecide;
  const retryRes = await kind.act(
    fakeAgent,
    { cardId: 'card-fail', action: SUPERAGENT_DECISION_ACTION, details: { taskId: task2.id, options: ['Retry'] } },
    'decide',
    { choice: 'Retry' },
  );
  assert.equal(retryRes.status, 'settled');
  assert.equal(retryRes.decision.phase, 'decided');

  // Clean dispose removes registration
  assert.equal(effects.length, 1);
  effects[0]();
  assert.equal(registered.has(SUPERAGENT_DECISION_ACTION), false);
});
