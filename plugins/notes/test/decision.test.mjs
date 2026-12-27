import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DECISION_TIMEOUT_MS, callNotesDecisions, rerankNoteSearchItems } from '../decision.mjs';

const makeHits = (count) => Array.from({ length: count }, (_, i) => ({
  path: `notes/doc-${i}.md`,
  kind: i === 0 ? 'filename' : 'content',
  line: i + 1,
  text: `synthetic snippet ${i}`,
}));

test('defaults to 3000ms timeout and skips service when opt-in is disabled', async () => {
  assert.equal(DEFAULT_DECISION_TIMEOUT_MS, 3000);
  let called = 0;
  const service = { decide: async () => { called++; return { answers: {} }; } };
  const items = makeHits(3);
  assert.equal(await rerankNoteSearchItems({ query: 'alpha', items, config: { enabled: false }, service }), items);
  assert.equal(await rerankNoteSearchItems({ query: 'alpha', items, config: { enabled: true }, service: null }), items);
  const single = items.slice(0, 1);
  assert.equal(await rerankNoteSearchItems({ query: 'alpha', items: single, config: { enabled: true }, service }), single);
  assert.equal(called, 0);
});

test('reranks at most top 20 items, keeps stable tie order, and preserves tail items unchanged', async () => {
  const items = makeHits(24);
  let received = null;
  const service = {
    async decide(request) {
      received = request;
      const answers = {};
      for (const key of Object.keys(request.questions)) {
        const idx = Number(key.slice(2));
        // Put idx 5 first, tie idx 2 and idx 4 at score 2, rest at 0.
        answers[key] = { score: idx === 5 ? 3 : (idx === 2 || idx === 4) ? 2 : 0, confidence: 0.9 };
      }
      return { answers };
    },
  };
  const ranked = await rerankNoteSearchItems({
    query: 'focus query',
    items,
    config: { enabled: true, timeoutMs: 2000 },
    service,
  });
  assert.equal(Object.keys(received.questions).length, 20);
  assert.equal(JSON.parse(received.input).hits.length, 20);
  assert.equal(ranked.length, 24);
  assert.equal(ranked[0].path, 'notes/doc-5.md');
  assert.equal(ranked[1].path, 'notes/doc-2.md');
  assert.equal(ranked[2].path, 'notes/doc-4.md');
  assert.deepEqual(ranked.slice(20).map(x => x.path), ['notes/doc-20.md', 'notes/doc-21.md', 'notes/doc-22.md', 'notes/doc-23.md']);
});

test('timeout and 429 trigger cooldown, deduplicated sanitized warn logs, and keep original order', async () => {
  const warns = [];
  const logger = { warn: msg => warns.push(msg) };
  const secretQuery = 'PRIVATE_QUERY_TOKEN_987';
  const secretSnippet = 'PRIVATE_NOTE_BODY_654';
  const items = [
    { path: 'a.md', kind: 'content', text: secretSnippet },
    { path: 'b.md', kind: 'content', text: 'other' },
  ];

  let timeoutCalls = 0;
  const slowService = {
    decide: (_req, { signal }) => new Promise((_resolve, reject) => {
      timeoutCalls++;
      signal.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError')), { once: true });
    }),
  };
  const r1 = await rerankNoteSearchItems({
    query: secretQuery,
    items,
    config: { enabled: true, timeoutMs: 25 },
    service: slowService,
    logger,
  });
  const r2 = await rerankNoteSearchItems({
    query: secretQuery,
    items,
    config: { enabled: true, timeoutMs: 25 },
    service: slowService,
    logger,
  });
  assert.deepEqual(r1, items);
  assert.deepEqual(r2, items);
  assert.equal(timeoutCalls, 1, 'second call is skipped during cooldown');
  assert.equal(warns.length, 2, 'one timeout warn and one deduplicated cooldown warn');
  assert.match(warns[0], /reason=timeout/);
  assert.match(warns[0], /cooldownMs=5000/);
  assert.match(warns[1], /cooling down/);
  // Third call during same cooldown does not spam another warning.
  await rerankNoteSearchItems({ query: secretQuery, items, config: { enabled: true, timeoutMs: 25 }, service: slowService, logger });
  assert.equal(warns.length, 2);

  let rateCalls = 0;
  const rateLimited = {
    decide: async () => {
      rateCalls++;
      throw Object.assign(new Error(`leak ${secretSnippet}`), { status: 429 });
    },
  };
  const r3 = await rerankNoteSearchItems({ query: secretQuery, items, config: { enabled: true }, service: rateLimited, logger });
  await rerankNoteSearchItems({ query: secretQuery, items, config: { enabled: true }, service: rateLimited, logger });
  assert.deepEqual(r3, items);
  assert.equal(rateCalls, 1);
  assert.match(warns[2], /reason=rate_limit/);
  assert.match(warns[2], /status=429/);
  assert.match(warns[2], /cooldownMs=30000/);
  for (const w of warns) {
    assert.ok(!w.includes(secretQuery), 'warn log must not leak query');
    assert.ok(!w.includes(secretSnippet), 'warn log must not leak snippet');
  }
});

test('propagates caller AbortError instead of swallowing cancellation', async () => {
  const controller = new AbortController();
  const service = {
    decide: (_req, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      controller.abort(new DOMException('cancelled by caller', 'AbortError'));
    }),
  };
  await assert.rejects(
    () => callNotesDecisions({
      input: '{}',
      questions: { h_0: { type: 'score', instructions: 'rate', criteria: ['0', '1', '2', '3'] } },
      config: { enabled: true, timeoutMs: 5000 },
      service,
      signal: controller.signal,
    }),
    { name: 'AbortError' },
  );
});

test('malformed responses fall back cleanly with warn log', async () => {
  const warns = [];
  const items = makeHits(2);
  const badService = { decide: async () => ({ answers: { h_0: { score: 9 }, h_1: { score: 1 } } }) };
  const result = await rerankNoteSearchItems({
    query: 'x',
    items,
    config: { enabled: true },
    service: badService,
    logger: { warn: msg => warns.push(msg) },
  });
  assert.deepEqual(result, items);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /malformed response/);
});

test('createAuxiliaryDecisionService streams JSON, handles fences, propagates 429 cooldown, and handles malformed output', async () => {
  const { createAuxiliaryDecisionService } = await import('../decision.mjs');
  const items = makeHits(2);
  let llmCalls = 0;
  const makeCtx = (chunks) => ({
    get: (key) => key === 'llm' ? {
      async prepareCall(cfg, _signal, configure) {
        llmCalls++;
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

  // Fenced JSON via text-delta
  const okSvc = createAuxiliaryDecisionService({
    ctx: makeCtx([
      { type: 'text-delta', text: '```json\n{"answers":{"h_0":{"score":1},"h_1":{"score":3}}}\n```' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
    slot,
  });
  const ranked = await rerankNoteSearchItems({ query: 'focus', items, config: { enabled: true }, service: okSvc });
  assert.equal(ranked[0].path, 'notes/doc-1.md');
  assert.equal(llmCalls, 1);

  // Disabled opt-in makes zero LLM calls
  await rerankNoteSearchItems({ query: 'focus', items, config: { enabled: false }, service: okSvc });
  assert.equal(llmCalls, 1);

  // Error finish with status 429 triggers cooldown
  const warns = [];
  const rateSvc = createAuxiliaryDecisionService({
    ctx: makeCtx([{ type: 'finish', reason: { kind: 'error', failure: { status: 429, code: 'RATE_LIMIT', message: 'slow down' } } }]),
    slot,
  });
  assert.deepEqual(await rerankNoteSearchItems({ query: 'q', items, config: { enabled: true }, service: rateSvc, logger: { warn: m => warns.push(m) } }), items);
  assert.equal(llmCalls, 2);
  assert.deepEqual(await rerankNoteSearchItems({ query: 'q', items, config: { enabled: true }, service: rateSvc, logger: { warn: m => warns.push(m) } }), items);
  assert.equal(llmCalls, 2, 'cooldown skips second LLM call');
  assert.match(warns[0], /Notes Auxiliary Model fallback:.*status=429/);

  // Malformed JSON falls back cleanly
  const badSvc = createAuxiliaryDecisionService({
    ctx: makeCtx([{ type: 'block-end', block: { type: 'text', text: 'not json at all' } }, { type: 'finish', reason: { kind: 'stop' } }]),
    slot,
  });
  assert.deepEqual(await rerankNoteSearchItems({ query: 'q', items, config: { enabled: true }, service: badSvc, logger: { warn: m => warns.push(m) } }), items);
  assert.match(warns.at(-1), /Notes Auxiliary Model returned malformed response/);
});

test('real Cordis LlmRuntime + AuxiliaryModel execute createAuxiliaryDecisionService end-to-end', async (t) => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { LlmRuntime, LlmAdapter, LlmError } = await import('@deepseek-ai/dsh-llm');
  const { AuxiliaryModel } = await import('@deepseek-ai/dsh-auxiliary-model');
  const { bindNotesAuxiliarySlot, createAuxiliaryDecisionService } = await import('../decision.mjs');

  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(LlmRuntime);

  let mode = 'ok';
  let adapterCalls = 0;
  let lastOptions = null;

  class MockAdapter extends LlmAdapter {
    providerInfo(provider) {
      return { id: provider, name: provider };
    }
    async listModels(provider) {
      return [{ provider, id: 'mock-flash', name: 'Mock Flash' }];
    }
    async resolveModel(provider, model) {
      return {
        provider,
        id: model,
        name: 'Mock Flash',
        reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }] },
      };
    }
    async *stream(options) {
      adapterCalls++;
      lastOptions = options;
      if (mode === '429') {
        throw new LlmError('rate limited', 'RATE_LIMIT', { status: 429 });
      }
      const payload = JSON.stringify({ answers: { h_0: { score: 0 }, h_1: { score: 3 }, h_2: { score: 2 } } });
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: payload };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: payload } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }

  ctx.llm.registerAdapter(['mock-provider'], new MockAdapter());
  await ctx.plugin(AuxiliaryModel, {
    model: 'automatic',
    candidates: [{ provider: 'mock-provider', model: 'mock-flash' }],
  });

  const slot = bindNotesAuxiliarySlot(ctx);
  assert.ok(slot, 'bindNotesAuxiliarySlot must succeed on a real Cordis Context');
  const service = createAuxiliaryDecisionService({
    ctx,
    slot,
    getPrimaryModel: () => ({ provider: 'mock-provider', model: 'mock-flash' }),
  });

  const items = makeHits(3);
  const ranked = await rerankNoteSearchItems({
    query: 'native auxiliary test',
    items,
    config: { enabled: true, timeoutMs: 3000 },
    service,
  });
  assert.equal(adapterCalls, 1);
  assert.equal(lastOptions.provider, 'mock-provider');
  assert.equal(lastOptions.model, 'mock-flash');
  assert.equal(lastOptions.reasoningEffort, 'off', 'defaultEffort lowest picks first supported effort');
  assert.equal(lastOptions.maxTokens, 512);
  assert.deepEqual(ranked.map(x => x.path), ['notes/doc-1.md', 'notes/doc-2.md', 'notes/doc-0.md']);

  // Verify real LlmRuntime error normalization triggers Auxiliary Model cooldown.
  mode = '429';
  const warns = [];
  const logger = { warn: m => warns.push(m) };
  assert.deepEqual(await rerankNoteSearchItems({ query: 'q', items, config: { enabled: true }, service, logger }), items);
  assert.equal(adapterCalls, 2);
  assert.deepEqual(await rerankNoteSearchItems({ query: 'q', items, config: { enabled: true }, service, logger }), items);
  assert.equal(adapterCalls, 2, '429 cooldown must suppress repeated adapter calls');
  assert.match(warns[0], /Notes Auxiliary Model fallback:.*reason=rate_limit.*status=429/);
  assert.match(warns[1], /Notes Auxiliary Model cooling down/);
});

test('redactForDecisions strips credentials, tokens, PII, and home paths before sending to Decisions', async () => {
  const { redactForDecisions } = await import('../decision.mjs');
  const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890';
  const raw = [
    'Notes in /home/alice/vault and /Users/bob/docs',
    'sk-proj1234567890abcdef ghp_1234567890abcdefghij1234 AIzaSyD1234567890abcdefghijklmno1234',
    `Authorization: Bearer mySecretToken1234567890 ${fakeJwt}`,
    'https://admin:s3cr3t@example.com/api?token=abc999&page=2',
    'password=supersecretpassword mail alice@example.com tel 13812345678',
    '-----BEGIN PRIVATE KEY-----\nSECRETKEYDATA\n-----END PRIVATE KEY-----',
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
    'SECRETKEYDATA',
    '/home/alice',
    '/Users/bob',
  ]) {
    assert.ok(!redacted.includes(secret), `expected redacted text not to include ${secret}`);
  }
  assert.match(redacted, /page=2/);
  assert.match(redacted, /~\/vault/);

  let sent = '';
  await rerankNoteSearchItems({
    query: 'alpha password=supersecretpassword',
    items: [
      { path: 'a.md', kind: 'content', text: raw },
      { path: 'b.md', kind: 'content', text: 'ordinary note' },
    ],
    config: { enabled: true },
    service: {
      async decide({ input }) {
        sent = input;
        return { answers: { h_0: { score: 2 }, h_1: { score: 1 } } };
      },
    },
  });
  assert.ok(!sent.includes('supersecretpassword'));
  assert.ok(!sent.includes('sk-proj1234567890abcdef'));
  assert.ok(!sent.includes('alice@example.com'));
});

test('isDecisionSlotEnabled gates rerank and conflict independently under useDecisions', async () => {
  const { isDecisionSlotEnabled, assessCognitiveConflicts } = await import('../decision.mjs');
  assert.equal(isDecisionSlotEnabled({ enabled: false, slots: { rerank: true, conflict: true } }, 'rerank'), false);
  assert.equal(isDecisionSlotEnabled({ enabled: true }, 'rerank'), true);
  assert.equal(isDecisionSlotEnabled({ enabled: true, slots: { rerank: false, conflict: true } }, 'rerank'), false);
  assert.equal(isDecisionSlotEnabled({ enabled: true, slots: { rerank: false, conflict: true } }, 'conflict'), true);

  let calls = 0;
  const service = {
    async decide({ questions }) {
      calls++;
      const answers = {};
      for (const [k, q] of Object.entries(questions)) {
        answers[k] = q.type === 'score' ? { score: 3 } : { noul: 0.9 };
      }
      return { answers };
    },
  };
  const items = [
    { path: 'a.md', kind: 'content', text: 'first' },
    { path: 'b.md', kind: 'content', text: 'second' },
  ];
  const rerankOff = { enabled: true, slots: { rerank: false, conflict: true } };
  assert.equal(await rerankNoteSearchItems({ query: 'q', items, config: rerankOff, service }), items);
  assert.equal(calls, 0);
  const conflictRes = await assessCognitiveConflicts({
    proposed: { title: 'A', trustTier: 'external', text: 'new' },
    candidates: [{ path: 'c.md', title: 'C', trustTier: 'user', text: 'old' }],
    config: rerankOff,
    service,
  });
  assert.equal(calls, 1);
  assert.equal(conflictRes.conflicts[0].candidateTrustTier, 'user');

  const conflictOff = { enabled: true, slots: { rerank: true, conflict: false } };
  assert.equal(await assessCognitiveConflicts({
    proposed: { title: 'A', text: 'new' },
    candidates: [{ path: 'c.md', title: 'C', text: 'old' }],
    config: conflictOff,
    service,
  }), null);
  assert.equal(calls, 1);
  await rerankNoteSearchItems({ query: 'q', items, config: conflictOff, service });
  assert.equal(calls, 2);
});
