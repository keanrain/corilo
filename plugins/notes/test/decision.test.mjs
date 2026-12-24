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

