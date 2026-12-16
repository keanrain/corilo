import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Tools from '@deepseek-ai/dsh-tools';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data';
import { buildSessionHeader, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import SessionStore from '@deepseek-ai/dsh-session-store';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ActionCards from '@deepseek-ai/dsh-action-cards';
import SkillRegistry from '@deepseek-ai/dsh-skill';
import * as todosPlugin from '../index.mjs';
import { ScheduleService } from '../schedule-service.mjs';
import {
  ACTION_PROPOSE_TODOS,
  TODO_ACTION_CARD_SKILL_NAME,
  buildActionCardRequestId,
  proposeTodosDetailsSchema,
  validateProposeTodosDetails,
  validateProposeTodosIndices,
} from '../action-cards.mjs';

function makeCardAnswer(payload) {
  return `Here are suggested tasks:\n\n\`\`\`action-card\n${JSON.stringify(payload)}\n\`\`\`\n`;
}

function appendProposalMessage(session, { turn, messageId, title, brief, details }) {
  session.append(
    'assistant/message',
    {
      turn,
      message: {
        id: messageId,
        role: 'assistant',
        content: [
          {
            type: 'text',
            text: makeCardAnswer({
              action: ACTION_PROPOSE_TODOS,
              title,
              brief,
              details,
            }),
          },
        ],
      },
    },
    { surfaceOp: 'append' },
  );
}

async function createActionCardsHarness(t, root) {
  const ctx = new Context();
  const agents = new Map();
  ctx.provide('agents', {
    get(id) {
      return agents.get(id);
    },
    withInitiator(_agent, fn) {
      return fn();
    },
  });
  ctx.provide('remoteAccess', {
    allows: () => true,
  });

  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  });

  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  await ctx.plugin(SkillRegistry);
  await ctx.plugin(ActionCards);
  ctx.tools.setRoot(new NativeToolRegistry());

  const fiber = await ctx.plugin(todosPlugin, { root });

  function createLiveAgent(id) {
    const header = buildSessionHeader({ id: SessionId(id), origin: 'user' });
    const data = new ArraySessionData(
      { header, inheritedEventCount: SessionLogOffset(0), events: [] },
      ctx.sessionData,
    );
    const session = ctx.sessions.prepare(data, { mode: 'create' });
    ctx.sessions.enter(session);
    ctx.sessions.announce(session);
    const agent = { id, session };
    agents.set(id, agent);
    return agent;
  }

  return { ctx, fiber, createLiveAgent };
}

test('proposeTodosDetailsSchema validates valid items and strictly rejects invalid/disallowed fields', () => {
  // Valid minimal & rich items
  const ok = proposeTodosDetailsSchema.safeParse({
    items: [
      { title: '  Draft launch checklist  ' },
      {
        title: 'Schedule design review',
        body: 'Confirm scope and timeline',
        priority: 'high',
        startAt: '2026-06-01',
        endAt: '2026-06-02',
        allDay: true,
        reminderAt: '2026-06-01T01:00:00Z',
      },
      {
        title: 'Urgent call',
        priority: 'urgent',
        startAt: null,
        endAt: null,
        allDay: false,
        reminderAt: null,
      },
    ],
  });
  assert.equal(ok.success, true);
  assert.equal(ok.data.items.length, 3);
  assert.equal(ok.data.items[0].title, 'Draft launch checklist');
  assert.equal(ok.data.items[1].priority, 'high');
  assert.equal(ok.data.items[2].startAt, null);

  // Max 20 items accepted; 21 rejected
  const twenty = validateProposeTodosDetails({
    items: Array.from({ length: 20 }, (_, i) => ({ title: `Task ${i + 1}` })),
  });
  assert.equal(twenty.success, true);
  const twentyOne = validateProposeTodosDetails({
    items: Array.from({ length: 21 }, (_, i) => ({ title: `Task ${i + 1}` })),
  });
  assert.equal(twentyOne.success, false);

  // Empty items / non-array / non-object rejected
  for (const bad of [
    null,
    undefined,
    [],
    'items',
    {},
    { items: [] },
    { items: 'nope' },
    { items: [{ title: 'Ok' }], extra: true },
    { items: [{ title: 'Ok' }], notePath: 'notes/a.md' },
    { items: [null] },
    { items: [{}] },
    { items: [{ title: '   ' }] },
    { items: [{ title: 'a'.repeat(201) }] },
    { items: [{ title: 'Ok', body: 'b'.repeat(4001) }] },
    { items: [{ title: 'Ok', body: 123 }] },
    { items: [{ title: 'Ok', priority: 'low' }] },
    { items: [{ title: 'Ok', priority: 'critical' }] },
    { items: [{ title: 'Ok', allDay: 'yes' }] },
    { items: [{ title: 'Ok', startAt: 12345 }] },
    { items: [{ title: 'Ok', endAt: {} }] },
    { items: [{ title: 'Ok', reminderAt: false }] },
  ]) {
    assert.equal(
      proposeTodosDetailsSchema.safeParse(bad).success,
      false,
      `Expected rejection for ${JSON.stringify(bad)}`,
    );
  }

  // Explicitly reject invalid dates, times, and ranges via taskValue()
  for (const invalidSchedule of [
    { title: 'End without start', endAt: '2026-06-02', allDay: true },
    { title: 'Timed end without start', endAt: '2026-06-02T10:00:00Z', allDay: false },
    { title: 'Equal all-day range', startAt: '2026-06-02', endAt: '2026-06-02', allDay: true },
    { title: 'Reversed all-day range', startAt: '2026-06-05', endAt: '2026-06-02', allDay: true },
    {
      title: 'Equal timed range',
      startAt: '2026-06-02T10:00:00Z',
      endAt: '2026-06-02T10:00:00Z',
      allDay: false,
    },
    {
      title: 'Reversed timed range',
      startAt: '2026-06-02T11:00:00Z',
      endAt: '2026-06-02T10:00:00Z',
      allDay: false,
    },
    { title: 'Invalid calendar date', startAt: '2026-02-30', allDay: true },
    { title: 'Garbage date', startAt: 'not-a-date', allDay: true },
    { title: 'Plain date on timed task', startAt: '2026-06-02', allDay: false },
    { title: 'Instant without offset', startAt: '2026-06-02T10:00:00', allDay: false },
    { title: 'Invalid reminderAt', reminderAt: 'tomorrow morning' },
  ]) {
    const res = proposeTodosDetailsSchema.safeParse({ items: [invalidSchedule] });
    assert.equal(
      res.success,
      false,
      `Expected schedule rejection for ${JSON.stringify(invalidSchedule)}`,
    );
  }

  // Explicitly reject Planner v3 forbidden & unknown fields
  for (const forbidden of [
    { title: 'Linked', notePath: 'Inbox.md' },
    { title: 'Recurring', recurrence: 'daily' },
    { title: 'Completed', status: 'done' },
    { title: 'With list', listId: 'list-1' },
    { title: 'Unknown', customField: 1 },
  ]) {
    const res = proposeTodosDetailsSchema.safeParse({ items: [forbidden] });
    assert.equal(res.success, false, `Expected rejection for ${JSON.stringify(forbidden)}`);
  }

  // Indices validator
  assert.deepEqual(validateProposeTodosIndices(undefined, 3), { ok: true, indices: [0, 1, 2] });
  assert.deepEqual(validateProposeTodosIndices({ indices: [2, 0] }, 3), { ok: true, indices: [2, 0] });
  assert.deepEqual(validateProposeTodosIndices({ indices: [] }, 3), { ok: false, reason: 'no_items_selected' });
  assert.deepEqual(validateProposeTodosIndices({ indices: [0, 0] }, 3), { ok: false, reason: 'invalid_indices' });
  assert.deepEqual(validateProposeTodosIndices({ indices: [-1] }, 3), { ok: false, reason: 'invalid_indices' });
  assert.deepEqual(validateProposeTodosIndices({ indices: [3] }, 3), { ok: false, reason: 'invalid_indices' });
  assert.deepEqual(validateProposeTodosIndices({ indices: [1.5] }, 3), { ok: false, reason: 'invalid_indices' });
  assert.deepEqual(validateProposeTodosIndices({ indices: '0' }, 3), { ok: false, reason: 'invalid_indices' });
});

test('real @deepseek-ai/dsh-action-cards creates selected tasks in SQLite, preserves idempotency, handles dismiss/failure, and disposes cleanly', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-todos-ac-'));
  const { ctx, fiber, createLiveAgent } = await createActionCardsHarness(t, root);

  // Tool count must remain exactly 13
  assert.equal(ctx.tools.getAll().length, 13);

  const agent = createLiveAgent('agent-ac-1');

  // Turn 1: Propose 3 tasks
  appendProposalMessage(agent.session, {
    turn: 1,
    messageId: 'card-msg-1',
    title: 'Weekly follow-ups',
    brief: 'Pick which tasks to add to Corilo Todos.',
    details: {
      items: [
        {
          title: 'Write release notes',
          body: 'Summarize P1 changes',
          priority: 'high',
          startAt: '2026-07-10',
          allDay: true,
        },
        {
          title: 'Skip this optional chore',
          priority: 'normal',
        },
        {
          title: 'Team sync',
          priority: 'urgent',
          startAt: '2026-07-11T09:00:00Z',
          endAt: '2026-07-11T09:30:00Z',
          allDay: false,
          reminderAt: '2026-07-11T08:45:00Z',
        },
      ],
    },
  });

  const viewBefore = ctx.actionCards.view(agent.session);
  assert.ok(viewBefore.proposals['card-msg-1'], 'Proposal should be admitted by actionCardProjection');

  // Empty indices refused without writing to SQLite
  const emptyRefusal = await ctx.actionCards.act(agent, 'card-msg-1', 'create', { indices: [] });
  assert.deepEqual(emptyRefusal, { status: 'refused', reason: 'no_items_selected' });

  // Invalid indices refused
  const dupRefusal = await ctx.actionCards.act(agent, 'card-msg-1', 'create', { indices: [0, 0] });
  assert.deepEqual(dupRefusal, { status: 'refused', reason: 'invalid_indices' });

  // Selective creation: indices [0, 2]
  const created = await ctx.actionCards.act(agent, 'card-msg-1', 'create', { indices: [0, 2] });
  assert.equal(created.status, 'settled');
  assert.equal(created.decision.cardId, 'card-msg-1');
  assert.equal(created.decision.action, ACTION_PROPOSE_TODOS);
  assert.equal(created.decision.phase, 'created');
  assert.equal(created.decision.data.createdCount, 2);
  assert.equal(created.decision.data.skippedCount, 1);
  assert.deepEqual(created.decision.data.titles, ['Write release notes', 'Team sync']);
  assert.equal(created.decision.data.ids.length, 2);

  // Verify action-cards/decision event was appended to session log and projected
  const decisionEvents = (await agent.session.readEvents()).filter(
    (e) => e.type === 'action-cards/decision',
  );
  assert.equal(decisionEvents.length, 1);
  assert.equal(decisionEvents[0].data.cardId, 'card-msg-1');
  assert.equal(decisionEvents[0].data.phase, 'created');
  assert.equal(ctx.actionCards.view(agent.session).decisions['card-msg-1'].phase, 'created');

  // Replaying act on same card is idempotent (no duplicate tasks, no extra decision)
  const replay = await ctx.actionCards.act(agent, 'card-msg-1', 'create', { indices: [0, 2] });
  assert.equal(replay.status, 'settled');
  assert.deepEqual(replay.decision.data.ids, created.decision.data.ids);
  assert.equal(
    (await agent.session.readEvents()).filter((e) => e.type === 'action-cards/decision').length,
    1,
  );

  // Replaying with the exact same cardId in a brand-new session still hits ScheduleService requestId cache!
  const agentReplay = createLiveAgent('agent-ac-replay');
  appendProposalMessage(agentReplay.session, {
    turn: 1,
    messageId: 'card-msg-1',
    title: 'Weekly follow-ups',
    brief: 'Replayed card with same cardId.',
    details: {
      items: [
        {
          title: 'Write release notes',
          body: 'Summarize P1 changes',
          priority: 'high',
          startAt: '2026-07-10',
          allDay: true,
        },
        {
          title: 'Skip this optional chore',
          priority: 'normal',
        },
        {
          title: 'Team sync',
          priority: 'urgent',
          startAt: '2026-07-11T09:00:00Z',
          endAt: '2026-07-11T09:30:00Z',
          allDay: false,
          reminderAt: '2026-07-11T08:45:00Z',
        },
      ],
    },
  });
  const replayOtherSession = await ctx.actionCards.act(agentReplay, 'card-msg-1', 'create', {
    indices: [0, 2],
  });
  assert.equal(replayOtherSession.status, 'settled');
  assert.deepEqual(
    replayOtherSession.decision.data.ids,
    created.decision.data.ids,
    'requestId dedupe cache must return exact same task IDs on replay',
  );
  assert.equal(buildActionCardRequestId('card-msg-1', 0), 'ac:card-msg-1:0');

  // Turn 2: Dismiss verb on undecided card creates 0 tasks and records dismissed
  appendProposalMessage(agent.session, {
    turn: 2,
    messageId: 'card-msg-2',
    title: 'Optional chores',
    brief: 'User chooses to ignore.',
    details: {
      items: [{ title: 'Should never be created' }],
    },
  });
  const dismissed = await ctx.actionCards.act(agent, 'card-msg-2', 'dismiss');
  assert.equal(dismissed.status, 'settled');
  assert.equal(dismissed.decision.phase, 'dismissed');
  assert.equal(ctx.actionCards.view(agent.session).decisions['card-msg-2'].phase, 'dismissed');

  // Turn 3: Omitting payload selects all items
  appendProposalMessage(agent.session, {
    turn: 3,
    messageId: 'card-msg-3',
    title: 'All items default',
    brief: 'No indices payload selects all items.',
    details: {
      items: [{ title: 'Default selected A' }, { title: 'Default selected B' }],
    },
  });
  const allCreated = await ctx.actionCards.act(agent, 'card-msg-3', 'create');
  assert.equal(allCreated.status, 'settled');
  assert.equal(allCreated.decision.phase, 'created');
  assert.equal(allCreated.decision.data.createdCount, 2);
  assert.equal(allCreated.decision.data.skippedCount, 0);

  // Turn 4: Invalid date proposal fails details schema at parse time -> refused before card can run
  appendProposalMessage(agent.session, {
    turn: 4,
    messageId: 'card-msg-4',
    title: 'Bad date task',
    brief: 'Invalid date rejected by schema.',
    details: {
      items: [{ title: 'Invalid date item', startAt: 'not-a-date', allDay: true }],
    },
  });
  const invalidDateRefusal = await ctx.actionCards.act(agent, 'card-msg-4', 'create', { indices: [0] });
  assert.deepEqual(invalidDateRefusal, { status: 'refused', reason: 'unavailable' });

  // Turn 4b: All selected items fail at store runtime (409 requestId conflict on reused cardId with different payload)
  // -> records phase 'failed' and remains dismissable via openPhases: ['failed']
  const agentConflictAll = createLiveAgent('agent-ac-conflict-all');
  appendProposalMessage(agentConflictAll.session, {
    turn: 1,
    messageId: 'card-msg-1',
    title: 'Conflicting payload on reused cardId',
    brief: 'Triggers 409 requestId conflict for index 0.',
    details: {
      items: [{ title: 'Completely different title on index 0' }],
    },
  });
  const failed = await ctx.actionCards.act(agentConflictAll, 'card-msg-1', 'create', { indices: [0] });
  assert.equal(failed.status, 'settled');
  assert.equal(failed.decision.phase, 'failed');
  assert.equal(failed.decision.data.failedCount, 1);
  assert.equal(failed.decision.data.skippedCount, 0);
  assert.equal(typeof failed.decision.data.error, 'string');
  assert.ok(failed.decision.data.error.length > 0);
  const dismissedAfterFail = await ctx.actionCards.act(agentConflictAll, 'card-msg-1', 'dismiss');
  assert.equal(dismissedAfterFail.status, 'settled');
  assert.equal(dismissedAfterFail.decision.phase, 'dismissed');

  // Turn 4c: Partial failure (3 items proposed; user selects [0, 1] and skips index 2;
  // index 0 conflicts on requestId, index 1 succeeds) -> failedCount (1) distinct from skippedCount (1)!
  const agentPartial = createLiveAgent('agent-ac-partial');
  appendProposalMessage(agentPartial.session, {
    turn: 1,
    messageId: 'card-msg-1',
    title: 'Partial failure test',
    brief: 'Index 0 conflicts with earlier card-msg-1:0; index 1 succeeds; index 2 is skipped by user.',
    details: {
      items: [
        { title: 'Conflicting index 0 title' },
        { title: 'Partial success task' },
        { title: 'User skipped task' },
      ],
    },
  });
  const partial = await ctx.actionCards.act(agentPartial, 'card-msg-1', 'create', {
    indices: [0, 1],
  });
  assert.equal(partial.status, 'settled');
  assert.equal(partial.decision.phase, 'created');
  assert.equal(partial.decision.data.createdCount, 1);
  assert.equal(partial.decision.data.skippedCount, 1);
  assert.equal(partial.decision.data.failedCount, 1);
  assert.deepEqual(partial.decision.data.titles, ['Partial success task']);
  assert.equal(partial.decision.data.ids.length, 1);
  assert.ok(Array.isArray(partial.decision.data.errors) && partial.decision.data.errors.length === 1);

  // Clean creation also reports failedCount: 0
  assert.equal(created.decision.data.failedCount, 0);
  assert.equal(allCreated.decision.data.failedCount, 0);

  // Turn 5: Proposal with forbidden notePath fails details schema -> create refused, dismiss allowed
  appendProposalMessage(agent.session, {
    turn: 5,
    messageId: 'card-msg-5',
    title: 'Disallowed note link',
    brief: 'Should be rejected by details schema.',
    details: {
      items: [{ title: 'Forbidden', notePath: 'notes/secret.md' }],
    },
  });
  const forbiddenRefusal = await ctx.actionCards.act(agent, 'card-msg-5', 'create', { indices: [0] });
  assert.deepEqual(forbiddenRefusal, { status: 'refused', reason: 'unavailable' });

  // Dispose plugin fiber cleanly
  await fiber.dispose();
  assert.equal(ctx.tools.getAll().length, 0);

  // After disposal, new create calls are refused as unavailable
  appendProposalMessage(agent.session, {
    turn: 6,
    messageId: 'card-msg-6',
    title: 'After dispose',
    brief: 'Kind is no longer registered.',
    details: { items: [{ title: 'Unregistered' }] },
  });
  const afterDispose = await ctx.actionCards.act(agent, 'card-msg-6', 'create', { indices: [0] });
  assert.deepEqual(afterDispose, { status: 'refused', reason: 'unavailable' });

  // Verify exact persisted records in Planner v3 SQLite
  const reopened = await ScheduleService.open(root);
  try {
    const listed = await reopened.tasks({ view: 'all', timeZone: 'UTC' });
    const titles = listed.items.map((item) => item.title).sort();
    assert.deepEqual(titles, [
      'Default selected A',
      'Default selected B',
      'Partial success task',
      'Team sync',
      'Write release notes',
    ]);
    const syncTask = listed.items.find((item) => item.title === 'Team sync');
    assert.equal(syncTask.priority, 'urgent');
    assert.equal(syncTask.allDay, false);
    assert.equal(syncTask.reminderAt, '2026-07-11T08:45:00Z');
    assert.equal(Object.hasOwn(syncTask, 'notePath'), false);
  } finally {
    reopened.close();
  }
});

test('on-demand skill provider registers with ctx.skills + ctx.actionCards and disposes cleanly', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-todos-ac-skill-'));
  const { ctx, fiber } = await createActionCardsHarness(t, root);

  const listBefore = await ctx.skills.list();
  const entry = listBefore.find((skill) => skill.name === TODO_ACTION_CARD_SKILL_NAME);
  assert.ok(entry, 'corilo-propose-todos skill should be listed');
  assert.equal(entry.invocation.modelInvocable, true);
  assert.equal(entry.invocation.userInvocable, false);

  const loaded = await ctx.skills.get(TODO_ACTION_CARD_SKILL_NAME);
  assert.ok(loaded, 'skill definition should load');
  assert.match(loaded.content, /```action-card/);
  assert.match(loaded.content, /"action": "corilo_propose_todos"/);
  assert.match(loaded.content, /notePath/);
  assert.match(loaded.content, /Markdown checklists/i);

  // Dispose plugin -> skill provider unregisters cleanly
  await fiber.dispose();
  const listAfter = await ctx.skills.list();
  assert.equal(
    listAfter.find((skill) => skill.name === TODO_ACTION_CARD_SKILL_NAME),
    undefined,
    'skill should be removed after fiber.dispose()',
  );
});

test('package.json whitelists action-cards.mjs and declares client action-cards injection', async () => {
  const pkgPath = new URL('../package.json', import.meta.url);
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  assert.ok(pkg.files.includes('action-cards.mjs'), 'files must include action-cards.mjs');
  assert.ok(
    pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-action-cards'),
    'dsh.client.inject must include @deepseek-ai/dsh-client-ui-action-cards',
  );
});
