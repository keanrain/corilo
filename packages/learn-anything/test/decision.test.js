import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditApprenticeFallback, callDecisions, pickConfusablePartners, rankPrereadBlocks, rerankMaterialBlocks, verifyHonesty } from '../src/host/decision.js'
import { configureDecisions, getDecisionConfig, getDecisionStatus, getGeminiDecisions, useGeminiDecisions, withDecisionConfig } from '../src/host/gemini-service.js'
import { ingestMaterial, materialSearch } from '../src/host/ingest.js'
import { withWorkspaceWrite } from '../src/host/store.js'

const config = { enabled: true }
const claim = {
  kpTitle: '独立买家', intuition: '账号与游客的口径不同', kind: 'transfer', source: 'learner_action',
  summary: '学习者独立改写了查询', artifact: 'playground/orders.sql', recentDialogue: '用户：游客每笔单独算。',
}
const unchecked = { checked: false, downgrade: false, reason: null, latencyMs: 0 }
const hit = (materialKind, text, score) => ({ materialKind, score, block: { title: text, text }, snippet: 'omitted' })
const hits = [hit('text', 'a', 6), hit('epub', 'b', 4)]
const primary = { id: 'a', title: '注册人数', intuition: '按账号' }
const candidates = Array.from({ length: 21 }, (_, i) => ({ id: `kp${i}`, title: `题材${i}`, intuition: '例'.repeat(300) }))
const probe = { input: 'test', questions: { one: { type: 'noul', instructions: 'Synthetic check' } } }
const answers = { one: { noul: 0.91, confidence: 0.85 } }
const probabilityAnswers = (echo, lacks) => ({ only_echoed_hint: { noul: echo }, lacks_independent_evidence: { noul: lacks } })

function companion(reply) {
  const calls = []
  return {
    calls,
    async decide(body, { signal }) {
      calls.push({ body, signal })
      return { answers: typeof reply === 'function' ? await reply(body) : reply }
    },
  }
}

test('decisions are strictly opt-in, even when a companion is installed', async t => {
  assert.deepEqual(getDecisionConfig(), { enabled: false, includeRepoBlocks: false, timeoutMs: 3000 })
  assert.equal(getGeminiDecisions(), null)
  assert.equal(await callDecisions({ ...probe, config }), null)
  const service = companion(answers)
  t.after(useGeminiDecisions(service))
  assert.equal(await callDecisions(probe), null)
  assert.equal(await rerankMaterialBlocks({ query: 'a', hits }), hits)
  assert.deepEqual(await verifyHonesty(claim), unchecked)
  assert.equal(await pickConfusablePartners({ primary, candidates }), null)
  t.after(configureDecisions({ enabled: 'false', includeRepoBlocks: 'false', timeoutMs: NaN }))
  assert.deepEqual(getDecisionConfig(), { enabled: false, includeRepoBlocks: false, timeoutMs: 3000 })
  assert.equal(await callDecisions(probe), null)
  assert.equal(service.calls.length, 0)
})

test('Cordis disposal and concurrent tool contexts isolate consent, service and timeout', async t => {
  const service = companion(answers)
  const local = companion(answers)
  const release = configureDecisions({ enabled: true, includeRepoBlocks: true })
  t.after(release)
  t.after(useGeminiDecisions(service))
  const second = configureDecisions({ enabled: false, timeoutMs: 10 })
  release()
  assert.equal(getDecisionConfig().timeoutMs, 10)
  second()
  assert.equal(getDecisionConfig().enabled, false)
  const requests = await Promise.all([
    withDecisionConfig({ enabled: true, service: local }, async () => {
      await Promise.resolve()
      assert.equal(getDecisionConfig().includeRepoBlocks, false)
      return callDecisions(probe)
    }),
    withDecisionConfig({ enabled: false, service }, () => callDecisions(probe)),
    withDecisionConfig({ enabled: true, service: null }, () => callDecisions(probe)),
  ])
  assert.deepEqual(requests[0].answers, answers)
  assert.deepEqual(requests.slice(1), [null, null])
  assert.deepEqual(local.calls[0].body, probe)
  assert.equal(local.calls[0].signal.aborted, false)
  assert.equal(service.calls.length, 0)
})

test('BM25 fusion preserves private slots, limits data to 20 eligible blocks and keeps ties stable', async () => {
  const privateHits = [hit('repo', 'REPO_CONTENT', 10), hit('repo', 'PRIVATE_PATH', 8)]
  const [a, b] = hits
  const c = hit('pdf', 'c', 1)
  const mixed = [privateHits[0], a, privateHits[1], b, c, hit(undefined, 'UNKNOWN_KIND', 1)]
  const service = companion({ b_0: { score: 0 }, b_1: { score: 3 }, b_2: { score: 0.5 } })
  const ranked = await rerankMaterialBlocks({ query: 'budget', hits: mixed, config, service })
  assert.deepEqual(ranked, [privateHits[0], b, privateHits[1], a, c, mixed[5]])
  assert.equal(mixed[1], a, 'caller snapshot stays intact')
  assert.doesNotMatch(JSON.stringify(service.calls), /REPO_CONTENT|PRIVATE_PATH|UNKNOWN_KIND|omitted/)
  assert.deepEqual(JSON.parse(service.calls[0].body.input).blocks.map(block => block.text), ['a', 'b', 'c'])
  for (const input of [privateHits, [...privateHits, b]]) {
    assert.equal(await rerankMaterialBlocks({ query: 'x', hits: input, config, service }), input)
  }
  assert.equal(service.calls.length, 1)
  const many = Array.from({ length: 21 }, (_, i) => hit('text', `chapter${i}`, 1))
  const tie = companion(({ questions }) => Object.fromEntries(Object.keys(questions).map(key => [key, { score: 2 }])))
  assert.deepEqual(await rerankMaterialBlocks({ query: 'x', hits: many, config, service: tie }), many)
  assert.equal(Object.keys(tie.calls[0].body.questions).length, 20)
  assert.doesNotMatch(tie.calls[0].body.input, /chapter20/)
})

test('search labels actual repository imports and waits for a decision outside the read snapshot', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-rerank-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const env = { cwd, now: () => new Date() }
  await mkdir(join(cwd, 'src'))
  await writeFile(join(cwd, 'src/private.js'), 'export const syntheticMarker = "alpha";')
  await writeFile(join(cwd, 'book.md'), '# First\nalpha and beta\n\n# Second\nalpha and gamma')
  for (const path of ['src', 'book.md']) await ingestMaterial.execute({ path }, env)
  let outside = 0
  const service = companion(async ({ questions }) => {
    await withWorkspaceWrite(cwd, () => { outside++ })
    return Object.fromEntries(Object.keys(questions).map(key => [key, { score: 1 }]))
  })
  const search = includeRepoBlocks => withDecisionConfig({ enabled: true, includeRepoBlocks, service },
    () => materialSearch.execute({ query: 'alpha' }, env))
  assert.match(await search(false), /syntheticMarker/)
  assert.doesNotMatch(JSON.stringify(service.calls[0].body), /syntheticMarker|private\.js/)
  assert.equal(Object.keys(service.calls[0].body.questions).length, 2)
  await search(true)
  assert.match(service.calls[1].body.input, /syntheticMarker/)
  assert.equal(outside, 2)
})

test('honesty check budgets each field, keeps the latest turns, and sends assistance even with oversized notes', async () => {
  const service = companion(probabilityAnswers(0.79, 0.84))
  assert.deepEqual(await verifyHonesty({ ...claim, recentDialogue: '   ', config, service }), unchecked)
  assert.equal(service.calls.length, 0)
  for (const ch of ['汉', '"', '\n', '\u0000', '🧩']) {
    const long = ch.repeat(10_000)
    const result = await verifyHonesty({
      ...claim, config, service, kpTitle: long, intuition: long, assistance: 'hint', summary: long, artifact: long,
      recentDialogue: long + 'END',
    })
    assert.equal(result.checked, true)
    assert.equal(result.downgrade, false)
    assert.equal(result.reason, null)
    assert.ok(result.latencyMs >= 0)
    const { input, questions } = service.calls.at(-1).body
    assert.ok(input.length <= 3800)
    const data = JSON.parse(input)
    for (const [field, max] of [[data.kpTitle, 160], [data.intuition, 600], [data.claim.summary, 400], [data.claim.artifact, 160], [data.recentDialogue, 2200]]) {
      assert.ok(field.length > 0 && field.length <= max)
      if (ch === '汉') assert.equal(field.length, max)
    }
    assert.equal(data.claim.assistance, 'hint')
    assert.equal(data.claim.source, 'learner_action')
    assert.ok(data.recentDialogue.endsWith('END'))
    assert.equal(questions.only_echoed_hint.type, 'noul')
    assert.equal(questions.lacks_independent_evidence.type, 'noul')
  }
})

test('honesty requires both valid answers, downgrading only at the specified thresholds', async () => {
  for (const [echo, lacks, expected] of [[0.8, 0, true], [0, 0.85, true], [0.799, 0.849, false]]) {
    const service = companion(probabilityAnswers(echo, lacks))
    const result = await verifyHonesty({ ...claim, config, service })
    assert.equal(result.checked, true)
    assert.equal(result.downgrade, expected)
    assert.equal(Boolean(result.reason), expected)
    assert.equal(JSON.parse(service.calls[0].body.input).claim.assistance, 'none')
  }
  for (const invalid of [null, [], { only_echoed_hint: { noul: 1 } }, probabilityAnswers('1', 1), probabilityAnswers(2, 1), probabilityAnswers(NaN, 1)]) {
    assert.deepEqual(await verifyHonesty({ ...claim, config, service: companion(invalid) }), unchecked)
  }
})

test('confusable partners come only from the bounded local candidate set', async () => {
  const pool = [primary, candidates[0], ...candidates]
  const service = companion(({ questions }) => ({
    ...Object.fromEntries(Object.keys(questions).map((key, i) => [key, { score: i / 10 }])),
    injected: { score: 3, id: 'untrusted' },
  }))
  const result = await pickConfusablePartners({ primary, candidates: pool, service, config })
  assert.deepEqual(result, ['kp19', 'kp18'])
  const data = JSON.parse(service.calls[0].body.input)
  assert.equal(data.candidates.length, 20)
  assert.ok(data.candidates.every(item => item.intuition.length === 200))
  assert.deepEqual(await pickConfusablePartners({ primary, candidates: pool, limit: 1, service, config }), ['kp19'])
  assert.equal(await pickConfusablePartners({ primary, candidates: pool, service: companion({}), config }), null)
})

test('provider failures, missing answers and invalid scores fall back to local behavior', async () => {
  for (const reply of [
    () => { throw new Error('offline') }, null, [], {}, { b_0: { score: 0 } },
    { b_0: { score: 4 }, b_1: { score: 0 } }, { b_0: { score: 0 }, b_1: { score: '2' } },
  ]) {
    const service = companion(reply)
    assert.equal(await rerankMaterialBlocks({ query: 'test', hits, service, config }), hits)
    assert.deepEqual(await verifyHonesty({ ...claim, service, config }), unchecked)
    assert.equal(await pickConfusablePartners({ primary, candidates, service, config }), null)
  }
})

test('429 cools only the failing service for 30 seconds, 5xx for five', async t => {
  let clock = 1000
  t.mock.method(Date, 'now', () => clock)
  for (const [status, duration] of [[429, 30_000], [503, 5000]]) {
    const service = companion(() => { throw Object.assign(new Error('provider'), { status }) })
    const run = () => callDecisions({ ...probe, config, service })
    assert.equal(await run(), null)
    clock += duration - 1
    assert.equal(await run(), null)
    assert.equal(service.calls.length, 1)
    assert.deepEqual((await callDecisions({ ...probe, config, service: companion(answers) })).answers, answers)
    clock++
    assert.equal(await run(), null)
    assert.equal(service.calls.length, 2)
  }
})

test('deadline bounds an uncooperative service and enters a five second cooldown', { timeout: 2000 }, async t => {
  let clock = 500
  t.mock.method(Date, 'now', () => clock)
  const service = companion(() => new Promise(() => {}))
  const run = () => callDecisions({ ...probe, config: { enabled: true, timeoutMs: 5 }, service })
  assert.equal(await run(), null)
  assert.equal(service.calls[0].signal.aborted, true)
  clock += 4999
  assert.equal(await run(), null)
  assert.equal(service.calls.length, 1)
  clock++
  assert.equal(await run(), null)
  assert.equal(service.calls.length, 2)
})

test('external cancellation propagates AbortError and never opens the circuit', async () => {
  const controller = new AbortController()
  const service = companion(() => new Promise(() => {}))
  const request = verifyHonesty({ ...claim, config, service, signal: controller.signal })
  controller.abort(new Error('user cancelled'))
  await assert.rejects(request, { name: 'AbortError' })
  assert.equal(service.calls[0].signal.aborted, true)
  await assert.rejects(callDecisions({ ...probe, config, service, signal: controller.signal }), { name: 'AbortError' })
  service.decide = async () => ({ answers })
  assert.deepEqual((await callDecisions({ ...probe, config, service })).answers, answers)

  const immediate = new AbortController()
  service.decide = () => {
    immediate.abort()
    throw new Error('adapter stopped')
  }
  await assert.rejects(callDecisions({ ...probe, config, service, signal: immediate.signal }), { name: 'AbortError' })
})

test('timeout, malformed response and cooldown emit warn logs and record sanitized status', async t => {
  let clock = 10_000
  t.mock.method(Date, 'now', () => clock)
  const warnings = []
  const logger = { warn: msg => warnings.push(msg) }

  const hanging = companion(() => new Promise(() => {}))
  const secretProbe = { input: 'TOP_SECRET_LEARNER_CODE', questions: { one: { type: 'noul', instructions: 'Check' } } }
  assert.equal(await callDecisions({ ...secretProbe, config: { enabled: true, timeoutMs: 5 }, service: hanging, logger }), null)
  assert.equal(getDecisionStatus(hanging).ok, false)
  assert.equal(getDecisionStatus(hanging).reason, 'timeout')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /reason=timeout/)
  assert.doesNotMatch(warnings[0], /TOP_SECRET_LEARNER_CODE/)

  // First call inside cooldown warns once; repeated calls stay silent until cooldown ends
  assert.equal(await callDecisions({ ...secretProbe, config: { enabled: true, timeoutMs: 5 }, service: hanging, logger }), null)
  assert.equal(getDecisionStatus(hanging).reason, 'cooldown')
  assert.equal(warnings.length, 2)
  assert.match(warnings[1], /cooling down/)
  assert.equal(await callDecisions({ ...secretProbe, config: { enabled: true, timeoutMs: 5 }, service: hanging, logger }), null)
  assert.equal(warnings.length, 2)

  const okService = companion(answers)
  assert.ok(await callDecisions({ ...secretProbe, config, service: okService, logger }))
  assert.equal(getDecisionStatus(okService).ok, true)
  assert.equal(getDecisionStatus(okService).reason, 'ok')
  assert.doesNotMatch(JSON.stringify(getDecisionStatus(okService)), /TOP_SECRET_LEARNER_CODE/)

  const badService = companion({ one: { noul: 99 } })
  assert.equal(await callDecisions({ ...secretProbe, config, service: badService, logger }), null)
  assert.equal(getDecisionStatus(badService).reason, 'invalid_response')
  assert.equal(warnings.length, 3)
  assert.match(warnings[2], /malformed response/)
})

test('rankPrereadBlocks enforces opt-in, repo privacy guard, 20-block cap, and safe fallback', async () => {
  const sampleBlocks = Array.from({ length: 22 }, (_, i) => ({
    index: i,
    title: `Block ${i}`,
    loc: `p.${i + 1}`,
    text: `synthetic block body ${i}`,
  }))
  const service = companion(({ questions }) => Object.fromEntries(
    Object.keys(questions).map((key, i) => [key, { score: i === 7 ? 3 : i === 3 ? 2 : 0 }]),
  ))

  assert.equal(await rankPrereadBlocks({ focus: 'goal', materialKind: 'text', candidates: sampleBlocks, config: { enabled: false }, service }), null)
  assert.equal(await rankPrereadBlocks({ focus: '   ', materialKind: 'text', candidates: sampleBlocks, config, service }), null)
  assert.equal(await rankPrereadBlocks({ focus: 'goal', materialKind: 'repo', candidates: sampleBlocks, config: { enabled: true, includeRepoBlocks: false }, service }), null)
  assert.equal(service.calls.length, 0)

  const ranked = await rankPrereadBlocks({ focus: 'goal', materialKind: 'text', candidates: sampleBlocks, limit: 2, config, service })
  assert.deepEqual(ranked, [7, 3])
  assert.equal(Object.keys(service.calls[0].body.questions).length, 20)
  assert.doesNotMatch(service.calls[0].body.input, /synthetic block body 20/)

  const repoRanked = await rankPrereadBlocks({ focus: 'goal', materialKind: 'repo', candidates: sampleBlocks.slice(0, 4), limit: 2, config: { enabled: true, includeRepoBlocks: true }, service: companion({ b_0: { score: 0 }, b_1: { score: 2 }, b_2: { score: 1 }, b_3: { score: 3 } }) })
  assert.deepEqual(repoRanked, [3, 1])

  assert.equal(await rankPrereadBlocks({ focus: 'goal', materialKind: 'text', candidates: sampleBlocks.slice(0, 3), config, service: companion(() => { throw new Error('offline') }) }), null)
  assert.equal(await rankPrereadBlocks({ focus: 'goal', materialKind: 'text', candidates: sampleBlocks.slice(0, 3), config, service: companion({ b_0: { score: 9 } }) }), null)
})

test('auditApprenticeFallback checks opt-in, thresholds, and returns Chinese must warnings without expertAnswer', async () => {
  const attempt = {
    answer: '0',
    confidence: 'low',
    steps: [{ basis: 'note', text: 'COUNT ignores NULL', quoteOk: true }],
    gaps: ['NULL rule unclear'],
  }
  const base = { kpTitle: 'COUNT 与 NULL', explanation: 'COUNT 数非空行。', task: '统计游客', attempt }
  const unused = companion({ leaked_outside_knowledge: { noul: 0.99 }, explanation_has_gap: { noul: 0.99 } })
  assert.equal(await auditApprenticeFallback({ ...base, config: { enabled: false }, service: unused }), null)
  assert.equal(unused.calls.length, 0)

  const leaked = await auditApprenticeFallback({
    ...base, config, service: companion({ leaked_outside_knowledge: { noul: 0.80 }, explanation_has_gap: { noul: 0.2 } }),
  })
  assert.equal(leaked.verdict, 'leaked')
  assert.equal(leaked.leaked, true)
  assert.equal(leaked.gapExposed, false)
  assert.equal(leaked.must.length, 1)
  assert.equal(leaked.expertAnswer, undefined)
  assert.match(leaked.must[0], /讲解之外/)

  const gap = await auditApprenticeFallback({
    ...base, config, service: companion({ leaked_outside_knowledge: { noul: 0.4 }, explanation_has_gap: { noul: 0.75 } }),
  })
  assert.equal(gap.verdict, 'gap_exposed')
  assert.equal(gap.gapExposed, true)
  assert.equal(gap.must.length, 1)
  assert.match(gap.must[0], /关键规则或边界条件/)

  const grounded = await auditApprenticeFallback({
    ...base, config, service: companion({ leaked_outside_knowledge: { noul: 0.79 }, explanation_has_gap: { noul: 0.74 } }),
  })
  assert.equal(grounded.verdict, 'grounded')
  assert.deepEqual(grounded.must, [])
})

test('createAuxiliaryDecisionService streams JSON, honors opt-in, and yields to geminiDecisions precedence', async t => {
  const { createAuxiliaryDecisionService } = await import('../src/host/decision.js')
  const { getDecisionBackend, useAuxiliaryDecisions } = await import('../src/host/gemini-service.js')
  let calls = 0
  const makeCtx = chunks => ({
    get: key => key === 'llm' ? {
      async prepareCall(cfg, _signal, configure) {
        calls++
        const resolved = configure ? configure(cfg, { id: 'deepseek-flash', supportedReasoningEfforts: ['off'] }) : cfg
        return {
          config: resolved,
          async *stream() {
            for (const c of chunks) yield c
          },
        }
      },
    } : null,
  })
  const slot = {
    async resolve() {
      return { route: { provider: 'deepseek-official', model: 'deepseek-flash' }, configure: c => c }
    },
  }
  const aux = createAuxiliaryDecisionService({
    ctx: makeCtx([
      { type: 'text-delta', text: '```json\n{"answers":{"one":{"noul":0.91}}}\n```' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
    slot,
  })
  const releaseAux = useAuxiliaryDecisions(aux)
  t.after(releaseAux)
  assert.equal(getGeminiDecisions(), aux)
  assert.equal(getDecisionBackend(), 'auxiliary-model')
  assert.equal(await callDecisions(probe), null, 'opt-in disabled must never call auxiliary model')
  assert.equal(calls, 0)
  assert.equal((await callDecisions({ ...probe, config })).answers.one.noul, 0.91)
  assert.equal(calls, 1)

  const gem = companion(answers)
  const releaseGem = useGeminiDecisions(gem)
  try {
    assert.equal(getGeminiDecisions(), gem)
    assert.equal(getDecisionBackend(), 'gemini-decisions')
    assert.equal((await callDecisions({ ...probe, config })).answers.one.noul, 0.91)
    assert.equal(gem.calls.length, 1)
    assert.equal(calls, 1, 'geminiDecisions takes precedence over auxiliary-model')
  } finally {
    releaseGem()
  }
  assert.equal(getGeminiDecisions(), aux)
})

test('redactForDecisions strips credentials, tokens, PII, and home paths including rerankMaterialBlocks', async () => {
  const { redactForDecisions } = await import('../src/host/decision.js')
  const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890'
  const raw = [
    'Read /home/alice/course and /Users/bob/book',
    'sk-proj1234567890abcdef ghp_1234567890abcdefghij1234 AIzaSyD1234567890abcdefghijklmno1234',
    `Authorization: Bearer mySecretToken1234567890 ${fakeJwt}`,
    'https://admin:s3cr3t@example.com/api?token=abc999&keep=1',
    'password=supersecretpassword alice@example.com 13812345678',
    '-----BEGIN RSA PRIVATE KEY-----\nPRIVATEKEYDATA\n-----END RSA PRIVATE KEY-----',
  ].join('\n')

  const redacted = redactForDecisions(raw)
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
    'PRIVATEKEYDATA',
    '/home/alice',
    '/Users/bob',
  ]) {
    assert.ok(!redacted.includes(secret), `expected redacted text not to include ${secret}`)
  }
  assert.match(redacted, /keep=1/)
  assert.match(redacted, /~\/course/)

  const svc = companion({ b_0: { score: 2 }, b_1: { score: 1 } })
  await rerankMaterialBlocks({
    query: 'closures password=supersecretpassword',
    hits: [
      { materialKind: 'text', score: 1, block: { title: 't', text: raw } },
      { materialKind: 'text', score: 0.5, block: { title: 't2', text: 'clean' } },
    ],
    config,
    service: svc,
  })
  assert.ok(!svc.calls[0].body.input.includes('supersecretpassword'))
  assert.ok(!svc.calls[0].body.input.includes('sk-proj1234567890abcdef'))
  assert.ok(!svc.calls[0].body.input.includes('alice@example.com'))
})
