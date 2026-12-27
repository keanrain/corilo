import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DECISION_TIMEOUT_MS,
  callSuperagentDecisions,
  classifyDispatchRole,
  classifySilentTurnEnd,
  auditReadyReport,
} from '../src/host/decision-service.js';

test('defaults to 3000ms timeout and fails open when disabled or missing service', async () => {
  assert.equal(DEFAULT_DECISION_TIMEOUT_MS, 3000);
  let called = 0;
  const service = { decide: async () => { called++; return { answers: {} }; } };
  assert.equal(await classifyDispatchRole({ brief: 'read docs', config: { enabled: false }, service }), null);
  assert.equal(await classifySilentTurnEnd({ title: 't', brief: 'b', lastMessage: 'done', config: { enabled: true }, service: null }), null);
  assert.equal(await auditReadyReport({ title: 't', brief: 'b', summary: 'ok', artifacts: [], config: { enabled: false }, service }), null);
  assert.equal(called, 0);
});

test('classifyDispatchRole routes strictly read-only research and keeps mutating tasks on worker', async () => {
  const mk = (ro, wr) => ({
    decide: async () => ({
      answers: {
        readonly_research: { noul: ro, confidence: 0.9 },
        needs_write_or_shell: { noul: wr, confidence: 0.9 },
      },
    }),
  });
  assert.equal(await classifyDispatchRole({ brief: 'summarize architecture docs', config: { enabled: true }, service: mk(0.92, 0.08) }), 'researcher');
  assert.equal(await classifyDispatchRole({ brief: 'summarize and update docs', config: { enabled: true }, service: mk(0.88, 0.35) }), null);
  assert.equal(await classifyDispatchRole({ brief: 'check tests', config: { enabled: true }, service: mk(0.75, 0.10) }), null);
  assert.equal(await classifyDispatchRole({ brief: '   ', config: { enabled: true }, service: mk(0.99, 0.0) }), null);
});

test('classifySilentTurnEnd picks highest confident category >= 0.75 or returns null', async () => {
  const mk = (likelyDone, askingUser, blockedError) => ({
    decide: async () => ({
      answers: {
        likely_done: { noul: likelyDone },
        asking_user: { noul: askingUser },
        blocked_error: { noul: blockedError },
      },
    }),
  });
  assert.deepEqual(
    await classifySilentTurnEnd({ title: 't', brief: 'b', lastMessage: 'All tests pass.', config: { enabled: true }, service: mk(0.88, 0.1, 0.05) }),
    { kind: 'likely_done', score: 0.88 },
  );
  assert.deepEqual(
    await classifySilentTurnEnd({ title: 't', brief: 'b', lastMessage: 'Should I keep option A or B?', config: { enabled: true }, service: mk(0.2, 0.91, 0.1) }),
    { kind: 'asking_user', score: 0.91 },
  );
  assert.deepEqual(
    await classifySilentTurnEnd({ title: 't', brief: 'b', lastMessage: 'Permission denied on socket.', config: { enabled: true }, service: mk(0.1, 0.2, 0.84) }),
    { kind: 'blocked_error', score: 0.84 },
  );
  assert.equal(
    await classifySilentTurnEnd({ title: 't', brief: 'b', lastMessage: 'Still thinking.', config: { enabled: true }, service: mk(0.6, 0.5, 0.4) }),
    null,
  );
});

test('auditReadyReport flags missed requirements or unsubstantiated claims >= 0.85 and stays clean otherwise', async () => {
  const mk = (missed, unsub) => ({
    decide: async () => ({
      answers: {
        missed_core_requirement: { noul: missed },
        unsubstantiated_completion: { noul: unsub },
      },
    }),
  });
  const missed = await auditReadyReport({ title: 't', brief: 'add tests and docs', summary: 'added docs', artifacts: [], config: { enabled: true }, service: mk(0.9, 0.2) });
  assert.equal(missed.flagged, true);
  assert.equal(missed.reason, 'missed_core_requirement');
  assert.ok(missed.note);

  const unsub = await auditReadyReport({ title: 't', brief: 'fix bug', summary: 'done', artifacts: [], config: { enabled: true }, service: mk(0.3, 0.87) });
  assert.equal(unsub.flagged, true);
  assert.equal(unsub.reason, 'unsubstantiated_completion');
  assert.ok(unsub.note);

  const clean = await auditReadyReport({ title: 't', brief: 'fix bug', summary: 'fixed and ran 12 tests', artifacts: [{ label: 'diff', path: 'a.js' }], config: { enabled: true }, service: mk(0.1, 0.05) });
  assert.deepEqual(clean, { flagged: false, reason: null, note: null });
});

test('timeout and errors trigger cooldown with sanitized warn logs and AbortError propagation', async () => {
  const warns = [];
  const logger = { warn: msg => warns.push(msg) };
  const secretBrief = 'TOP_SECRET_BRIEF_ABC';
  let calls = 0;
  const slow = {
    decide: (_req, { signal }) => new Promise((_resolve, reject) => {
      calls++;
      signal.addEventListener('abort', () => reject(new DOMException('timeout', 'TimeoutError')), { once: true });
    }),
  };
  assert.equal(await classifyDispatchRole({ brief: secretBrief, config: { enabled: true, timeoutMs: 25 }, service: slow, logger }), null);
  assert.equal(await classifyDispatchRole({ brief: secretBrief, config: { enabled: true, timeoutMs: 25 }, service: slow, logger }), null);
  assert.equal(await classifyDispatchRole({ brief: secretBrief, config: { enabled: true, timeoutMs: 25 }, service: slow, logger }), null);
  assert.equal(calls, 1);
  assert.equal(warns.length, 2, 'deduplicated cooldown warn');
  assert.match(warns[0], /reason=timeout/);
  assert.match(warns[1], /cooling down/);
  for (const msg of warns) assert.ok(!msg.includes(secretBrief));

  const ac = new AbortController();
  const cancelling = {
    decide: (_req, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      ac.abort(new DOMException('cancelled', 'AbortError'));
    }),
  };
  await assert.rejects(
    () => callSuperagentDecisions({
      input: '{}',
      questions: { q: { type: 'noul', instructions: 'x' } },
      config: { enabled: true, timeoutMs: 5000 },
      service: cancelling,
      signal: ac.signal,
    }),
    { name: 'AbortError' },
  );
});

test('createAuxiliaryDecisionService streams JSON, honors opt-in, and triggers 429 cooldown', async () => {
  const { createAuxiliaryDecisionService } = await import('../src/host/decision-service.js');
  let calls = 0;
  const makeCtx = (chunks) => ({
    get: (key) => key === 'llm' ? {
      async prepareCall(cfg, _signal, configure) {
        calls++;
        const resolved = configure ? configure(cfg, { id: 'deepseek-flash', supportedReasoningEfforts: ['off'] }) : cfg;
        return {
          config: resolved,
          async *stream() {
            for (const c of chunks) yield c;
          },
        };
      },
    } : null,
  });
  const slot = {
    async resolve() {
      return { route: { provider: 'deepseek-official', model: 'deepseek-flash' }, configure: (c) => c };
    },
  };
  const okSvc = createAuxiliaryDecisionService({
    ctx: makeCtx([
      { type: 'text-delta', text: '```json\n{"answers":{"readonly_research":{"noul":0.95},"needs_write_or_shell":{"noul":0.1}}}\n```' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
    slot,
  });
  assert.equal(await classifyDispatchRole({ brief: 'summarize docs', config: { enabled: false }, service: okSvc }), null);
  assert.equal(calls, 0);
  assert.equal(await classifyDispatchRole({ brief: 'summarize docs', config: { enabled: true }, service: okSvc }), 'researcher');
  assert.equal(calls, 1);

  const warns = [];
  const rateSvc = createAuxiliaryDecisionService({
    ctx: makeCtx([{ type: 'finish', reason: { kind: 'error', failure: { status: 429, code: 'RATE_LIMIT', message: 'busy' } } }]),
    slot,
  });
  assert.equal(await classifyDispatchRole({ brief: 'x', config: { enabled: true }, service: rateSvc, logger: { warn: m => warns.push(m) } }), null);
  assert.equal(calls, 2);
  assert.equal(await classifyDispatchRole({ brief: 'x', config: { enabled: true }, service: rateSvc, logger: { warn: m => warns.push(m) } }), null);
  assert.equal(calls, 2, 'cooldown skips repeated calls');
  assert.match(warns[0], /status=429/);
});

test('redactForDecisions strips credentials, tokens, PII, and home paths before sending to Decisions', async () => {
  const { redactForDecisions } = await import('../src/host/decision-service.js');
  const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890';
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----';
  const raw = [
    'Review repo /home/alice/project and /Users/bob/notes',
    'sk-proj1234567890abcdef ghp_1234567890abcdefghij1234 AIzaSyD1234567890abcdefghijklmno1234',
    `Authorization: Bearer mySecretToken1234567890 and ${fakeJwt}`,
    'https://admin:s3cr3t@example.com/repo?token=abc999&keep=1',
    'password="supersecretpassword"',
    'contact alice@example.com or +86 13812345678',
    pem,
  ].join('\n');

  const redacted = redactForDecisions(raw);
  for (const secret of [
    'sk-proj1234567890abcdef',
    'ghp_1234567890abcdefghij1234',
    'AIzaSyD1234567890abcdefghijklmno1234',
    'mySecretToken1234567890',
    fakeJwt,
    'admin:s3cr3t',
    'token=abc999',
    'supersecretpassword',
    'alice@example.com',
    '13812345678',
    'MIIEowIBAAKCAQEA',
    '/home/alice',
    '/Users/bob',
  ]) {
    assert.ok(!redacted.includes(secret), `expected redacted text not to include ${secret}`);
  }
  assert.match(redacted, /keep=1/);
  assert.match(redacted, /Review repo ~\/project and ~\/notes/);

  let sent = '';
  const service = {
    async decide({ input }) {
      sent = input;
      return { answers: { readonly_research: { noul: 0.9 }, needs_write_or_shell: { noul: 0.1 } } };
    },
  };
  await classifyDispatchRole({ brief: raw, config: { enabled: true }, service });
  assert.ok(!sent.includes('supersecretpassword'));
  assert.ok(!sent.includes('sk-proj1234567890abcdef'));
  assert.ok(!sent.includes('alice@example.com'));
});

test('isDecisionSlotEnabled gates dispatchRole, silentTurn, readyAudit, and heartbeat independently', async () => {
  const {
    isDecisionSlotEnabled,
    SUPERAGENT_DECISION_SLOTS,
    evaluateHeartbeatWorthiness,
  } = await import('../src/host/decision-service.js');
  assert.deepEqual(SUPERAGENT_DECISION_SLOTS, ['dispatchRole', 'silentTurn', 'readyAudit', 'heartbeat']);

  let calls = 0;
  const service = {
    async decide({ questions }) {
      calls++;
      return { answers: Object.fromEntries(Object.keys(questions).map(k => [k, { noul: 0.9 }])) };
    },
  };

  // Global disabled overrides all slots.
  assert.equal(isDecisionSlotEnabled({ enabled: false, slots: { heartbeat: true } }, 'heartbeat'), false);
  assert.equal(await evaluateHeartbeatWorthiness({
    scheduleKey: 'daily',
    changedFields: ['memory'],
    summary: {},
    config: { enabled: false, slots: { heartbeat: true } },
    service,
  }), null);
  assert.equal(calls, 0);

  // Only heartbeat enabled.
  const onlyHeartbeat = {
    enabled: true,
    slots: { dispatchRole: false, silentTurn: false, readyAudit: false, heartbeat: true },
  };
  assert.equal(await classifyDispatchRole({ brief: 'read docs', config: onlyHeartbeat, service }), null);
  assert.equal(await classifySilentTurnEnd({ title: 't', brief: 'b', lastMessage: 'done', config: onlyHeartbeat, service }), null);
  assert.equal(await auditReadyReport({ title: 't', brief: 'b', summary: 's', artifacts: [], config: onlyHeartbeat, service }), null);
  assert.equal(calls, 0);

  const worth = await evaluateHeartbeatWorthiness({
    scheduleKey: 'daily',
    changedFields: ['memory'],
    summary: { inboxCount: 0 },
    config: onlyHeartbeat,
    service,
  });
  assert.equal(calls, 1);
  assert.equal(worth.worthNotifying, true);
});
