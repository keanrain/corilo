import { test } from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdir, readFile, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_PREFERENCES,
  preferencesPath,
  readGlobalPreferences,
  readPreferences,
  resetPreferences,
  saveGlobalPreferences,
  readSettingsView,
  savePreferences,
  validatePreferences,
} from '../src/host/settings.js'
import {
  callDecisions,
  checkStatementHealth,
  rerankMaterialBlocks,
  testDecisionConnection,
} from '../src/host/decision.js'
import {
  clearSessionPool,
  consumeShownQuestion,
  findPooledQuestion,
  parseExaminerQuestion,
  rememberGeneratedQuestion,
} from '../src/host/question-pool.js'
import { assessAnswer } from '../src/host/assessment.js'
import { emptyReviews, kpFreshness } from '../src/host/review.js'
import { formatQuizAnswer } from '../src/quiz/answer.js'
import { marker, outlineView, parseView, targetMapView } from '../src/host/render.js'
import { registerLearningApi } from '../src/host/ui.js'
import { evidence } from './helpers/assessment.js'
import { exportTargetMarkdown } from '../src/host/target-edit.js'
import { readOutline, saveOutline } from '../src/host/tools/course.js'
import * as store from '../src/host/store.js'
import * as tools from '../src/host/tools.js'
import { useGeminiDecisions } from '../src/host/gemini-service.js'

// Adapts a fetch-style fake into the DSH shared service shape ({ decide }).
const svc = (fake) => ({
  decide: async (body, { signal } = {}) => {
    const res = await fake('dsh://geminiDecisions', { method: 'POST', headers: {}, body: JSON.stringify(body), signal })
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: 502 })
    return JSON.parse(await res.text())
  },
})

function snapshotEnv(t) {
  const prevDedicated = process.env.LEARN_DECISION_API_KEY
  const prevGemini = process.env.GEMINI_API_KEY
  t.after(() => {
    if (prevDedicated === undefined) delete process.env.LEARN_DECISION_API_KEY
    else process.env.LEARN_DECISION_API_KEY = prevDedicated
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY
    else process.env.GEMINI_API_KEY = prevGemini
  })
}

test('settings validate bounds, reject apiKey persistence/links, and never echo secrets', async (t) => {
  snapshotEnv(t)
  const cwd = await mkdtemp(join(tmpdir(), 'learn-settings-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))

  assert.deepEqual(await readPreferences(cwd), DEFAULT_PREFERENCES)
  assert.throws(() => validatePreferences({ decision: { apiKey: 'forbidden' } }), /Unsupported decision/)
  assert.throws(() => validatePreferences({ decision: { threshold: 0.6 } }), /0\.65 and 0\.98/)
  assert.throws(() => validatePreferences({ decision: { threshold: 0.99 } }), /0\.65 and 0\.98/)
  assert.throws(() => validatePreferences({ decision: { timeoutMs: 400 } }), /500 and 8000/)
  assert.throws(() => validatePreferences({ decision: { timeoutMs: 1200.5 } }), /500 and 8000/)
  assert.throws(() => validatePreferences({ decision: { endpoint: 'http://example.com/v1beta/decisions' } }), /HTTPS/)
  assert.throws(() => validatePreferences({ decision: { endpoint: 'https://user:pass@example.com/v1beta/decisions' } }), /credentials/)
  assert.equal(
    validatePreferences({ decision: { endpoint: 'http://127.0.0.1:8080/v1beta/decisions' } }, { allowLocalEndpoint: true }).decision.endpoint,
    'http://127.0.0.1:8080/v1beta/decisions',
  )

  const saved = await savePreferences(cwd, {
    decision: { enabled: true, threshold: 0.9, statementCheck: false },
    ui: { compactQuiz: true },
  })
  assert.equal(saved.decision.enabled, true)
  assert.equal(saved.decision.threshold, 0.9)
  assert.equal(saved.decision.statementCheck, false)
  assert.equal(saved.ui.compactQuiz, true)
  assert.deepEqual(await readPreferences(cwd), saved)

  const view = await readSettingsView(cwd)
  assert.deepEqual(view.decisionStatus, { serviceAvailable: false, active: false })
  const release = useGeminiDecisions(svc(async () => new Response('{}')))
  try {
    assert.deepEqual((await readSettingsView(cwd)).decisionStatus, { serviceAvailable: true, active: true })
  } finally { release() }

  // Hardlink and symlink rejection on preferences.json.
  const alias = join(cwd, 'alias-pref.json')
  await link(preferencesPath(cwd), alias)
  await assert.rejects(readPreferences(cwd), /ordinary unlinked file/)
  await rm(preferencesPath(cwd))
  await symlink(alias, preferencesPath(cwd))
  await assert.rejects(savePreferences(cwd, { ui: { compactQuiz: false } }), /ordinary unlinked file/)
})

test('decision wire format, statement health check + fallback, material rerank, and connection test', async (t) => {
  snapshotEnv(t)
  const cwd = await mkdtemp(join(tmpdir(), 'learn-decision-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))

  await assert.rejects(testDecisionConnection(cwd), /未提供 Gemini Decisions 服务/)

  await savePreferences(cwd, {
    decision: { enabled: true, endpoint: 'https://decision.example/v1beta/decisions', threshold: 0.85 },
  })

  let captured = null
  const model = { id: 'm', type: 'discriminative', concept: '边际成本', reference: 'INTERNAL-SECRET-REF-RULE' }
  const decFetch = async (url, init) => {
    captured = { url, method: init.method, headers: init.headers, body: JSON.parse(init.body) }
    return new Response(JSON.stringify({
      answers: {
        has_trigger: { noul: 0.91, confidence: 0.91 },
        has_boundary: { noul: 0.2, confidence: 0.88 },
        matches_rule: { noul: 0.93, confidence: 0.93 },
        copied_verbatim: { noul: 0.08, confidence: 0.92 },
        completeness: { score: 2.5 },
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  const health = await checkStatementHealth({
    cwd,
    model,
    statement: '当增加一单位产量时新增出来的成本。',
    service: svc(decFetch),
  })
  assert.equal(captured.method, 'POST')
  assert.ok(!('model' in captured.body) && !('apiKey' in captured.body), 'the shared service owns model and credentials')
  assert.ok(captured.body.input && captured.body.questions)
  assert.ok(Array.isArray(captured.body.questions.completeness.criteria))
  assert.equal(health.mode, 'decision')
  assert.equal(health.summaryKey, 'statement_needs_boundary')
  assert.equal(health.score, 2.5)
  assert.ok(!JSON.stringify(health).includes('INTERNAL-SECRET-REF-RULE'))

  // Failure falls back cleanly to local heuristic without throwing.
  const fallback = await checkStatementHealth({
    cwd,
    model,
    statement: '因为产量变化决定成本，除非固定不变，否则会增加。',
    service: svc(async () => new Response('down', { status: 503 })),
  })
  assert.equal(fallback.mode, 'heuristic')
  assert.equal(fallback.fallback, true)
  assert.equal(fallback.summaryKey, 'statement_ready')

  // Invalid callDecisions payloads fail closed with status 502.
  await assert.rejects(
    callDecisions({ input: 'x', questions: {}, config: {}, service: { decide: async () => ({ answers: null }) } }),
    (err) => err.status === 502,
  )

  // Material rerank reorders hits using decision score + BM25, and preserves hits on failure.
  const hits = [
    { block: { id: 'b0', title: '无关背景', text: '提到关键词一次' }, score: 5 },
    { block: { id: 'b1', title: '核心定义', text: '直接定义目标概念的完整原理' }, score: 4 },
  ]
  const reranked = await rerankMaterialBlocks({
    cwd,
    query: '目标概念',
    hits,
    service: svc(async () => new Response(JSON.stringify({
      answers: { b_0: { score: 0 }, b_1: { score: 3 } },
    }), { status: 200 })),
  })
  assert.deepEqual(reranked.map((h) => h.block.id), ['b1', 'b0'])
  const unchanged = await rerankMaterialBlocks({
    cwd,
    query: '目标概念',
    hits,
    service: { decide: async () => { throw new Error('network down') } },
  })
  assert.deepEqual(unchanged.map((h) => h.block.id), ['b0', 'b1'])

  // testDecisionConnection sanity probe succeeds with synthetic response.
  const conn = await testDecisionConnection(cwd, {}, {
    service: svc(async () => new Response(JSON.stringify({
      answers: { sanity: { noul: 0.99 } },
    }), { status: 200 })),
  })
  assert.equal(conn.ok, true)
  assert.equal(conn.probability, 0.99)
})

test('fastAssessWithDecision handles verified fast path and escalates uncertain/incomplete/transfer/error cases', async (t) => {
  snapshotEnv(t)
  const cwd = await mkdtemp(join(tmpdir(), 'learn-fast-assess-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await savePreferences(cwd, {
    decision: { enabled: true, endpoint: 'https://decision.example/v1beta/decisions', threshold: 0.85, fastGrading: true },
  })

  const question = '新情境：如果只有结果出现，能单独确定唯一原因吗？'
  const answer = formatQuizAnswer({
    id: 'q-fast',
    title: '新情境判断',
    answers: [{ prompt: '你的判断', value: '不能，因为一个结果可能有多个原因。' }],
    confidence: 'sure',
  })
  const makeSession = (events) => ({ id: 's-fast', seq: events.length, eventAt: (i) => events[i] })
  const quizCall = { type: 'tool/call', data: { name: 'quiz_show', callId: 'c1', arguments: JSON.stringify({ question }) } }
  const quizResult = {
    type: 'tool/result',
    data: {
      message: {
        source: { kind: 'tool', callId: 'c1' },
        content: [{ type: 'text', text: marker({ view: 'quiz', id: 'q-fast', question, purpose: 'verify', ui: 'root = Quiz("新情境", "scenario", [Reason("你的判断")], 2)' }) }],
      },
    },
  }
  const userMsg = { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: answer }] } }
  const context = {
    target: { kpId: 'cause', modelId: 'm' },
    reference: '一个结果可能有多个原因',
    attributions: ['confused_boundary', 'overgeneralized'],
    records: [],
    examples: [],
  }
  const baseArgs = { question, questionType: 'scenario', difficulty: 2 }
  const ui = 'root = Quiz("新情境", "scenario", [Reason("你的判断")], 2)'
  const card = rememberGeneratedQuestion('s-fast', ['【题目】' + question, '【题型】scenario', '【难度】2',
    '【标准答案】不能单独确定，因为存在其他原因', '【互动】' + ui].join('\n'))
  assert.ok(consumeShownQuestion('s-fast', question, { ref: card.ref, id: 'q-fast', ui }))
  t.after(() => clearSessionPool('s-fast'))

  // 1. High confidence -> bypasses runExaminer cleanly.
  let examinerCalls = 0
  const examinerFallback = async () => {
    examinerCalls++
    return JSON.stringify({ verdict: 'correct', questionType: 'scenario', difficulty: 2, novel: true, explainedRule: true, feedback: '考官兜底判定。', output: '标准答案' })
  }
  const fastPayload = (overrides = {}) => JSON.stringify({
    answers: {
      card_complete: { noul: 0.94 },
      verdict: { choice: 'correct', confidence: 0.93 },
      explained_rule: { noul: 0.9, confidence: 0.91 },
      novel: { noul: 0.92, confidence: 0.9 },
      attribution: { choice: 'other', confidence: 0.89 },
      ...overrides,
    },
  })

  const fastResult = await assessAnswer(
    makeSession([quizCall, quizResult, userMsg]),
    baseArgs,
    context,
    examinerFallback,
    { cwd, service: svc(async () => new Response(fastPayload(), { status: 200 })) },
  )
  assert.equal(examinerCalls, 0)
  assert.equal(fastResult.verdict, 'correct')
  assert.equal(fastResult.novel, true)
  assert.equal(fastResult.evidence.assessor, 'decision')
  assert.match(fastResult.evidence.examinerDigest, /^[a-f0-9]{64}$/)

  // 2. Repeated exact question still forces novel: false even when Decision says novel.
  const repeatSession = makeSession([
    { type: 'assistant/message', data: { content: [{ type: 'text', text: question }] } },
    quizCall,
    quizResult,
    userMsg,
  ])
  const repeatedFast = await assessAnswer(
    repeatSession,
    baseArgs,
    context,
    examinerFallback,
    { cwd, service: svc(async () => new Response(fastPayload(), { status: 200 })) },
  )
  assert.equal(examinerCalls, 0)
  assert.equal(repeatedFast.novel, false)

  // 3. Low confidence, incomplete card, incorrect type, missing type, wrong/partial verdicts, unexplained rule, and HTTP failure all escalate to examiner.
  for (const [argsOverride, mockFetch] of [
    [baseArgs, async () => new Response(fastPayload({ verdict: { choice: 'correct', confidence: '0.99' } }), { status: 200 })],
    [baseArgs, async () => new Response(fastPayload({ novel: { noul: 0.53, confidence: 0.97 } }), { status: 200 })],
    [baseArgs, async () => new Response(fastPayload({ explained_rule: { noul: 1.2 } }), { status: 200 })],
    [baseArgs, async () => new Response(fastPayload({ card_complete: { noul: 0.7 } }), { status: 200 })],
    [baseArgs, async () => new Response(fastPayload({ verdict: { choice: 'correct', confidence: 0.72 } }), { status: 200 })],
    [baseArgs, async () => new Response(fastPayload({ verdict: { choice: 'partial', confidence: 0.96 } }), { status: 200 })],
    [baseArgs, async () => new Response(fastPayload({ verdict: { choice: 'wrong', confidence: 0.96 } }), { status: 200 })],
    [baseArgs, async () => new Response(fastPayload({ explained_rule: { noul: 0.2, confidence: 0.95 } }), { status: 200 })],
    [{ ...baseArgs, questionType: 'transfer' }, async () => new Response(fastPayload({ verdict: { choice: 'correct', confidence: 0.89 } }), { status: 200 })],
    [{ question }, async () => new Response(fastPayload(), { status: 200 })],
    [baseArgs, async () => new Response('err', { status: 502 })],
  ]) {
    const before = examinerCalls
    const res = await assessAnswer(makeSession([quizCall, quizResult, userMsg]), argsOverride, context, examinerFallback, { cwd, service: svc(mockFetch) })
    assert.equal(examinerCalls, before + 1)
    assert.equal(res.feedback, '考官兜底判定。')
  }
})

test('question pool parses, deduplicates, retrieves, consumes, and clears session questions', () => {
  const sid = 'pool-session-1'
  clearSessionPool(sid)
  assert.equal(parseExaminerQuestion('【判定】correct'), null)
  assert.equal(parseExaminerQuestion('【题目】缺少答案'), null)

  const sample = `【题目】咖啡店夜班多开一小时算边际成本吗？\n【题型】discriminate-neg\n【难度】3\n【标准答案】算，因为属于新增决策的额外支出\n【互动】\nroot = Quiz("咖啡店", "discriminate-neg", [Reason("为什么？")])`
  const remembered = rememberGeneratedQuestion(sid, sample)
  assert.equal(remembered.difficulty, 3)
  assert.equal(remembered.questionType, 'discriminate-neg')
  assert.equal(remembered.hasInteractive, true)

  const hit = findPooledQuestion(sid, 3)
  assert.equal(hit.question, '咖啡店夜班多开一小时算边际成本吗？')
  assert.equal(findPooledQuestion(sid, 4), null)
  assert.equal(consumeShownQuestion(sid, '咖啡店夜班多开一小时算边际成本吗？'), true)
  assert.equal(findPooledQuestion(sid, 3), null)
  rememberGeneratedQuestion(sid, sample)
  clearSessionPool(sid)
  assert.equal(findPooledQuestion(sid, 3), null)
})

test('ui.js routes handle target/check, settings/read|save|test, and outline/save without AbortSignal leaking into now', async (t) => {
  snapshotEnv(t)
  delete process.env.LEARN_DECISION_API_KEY
  delete process.env.GEMINI_API_KEY
  const cwd = await mkdtemp(join(tmpdir(), 'learn-ui-routes-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))

  await tools.courseSave.execute({
    goal: '路由学习',
    status: 'planning',
    chapters: [{ title: '第一章', kps: [{ id: 'kp-1', title: '概念一', kind: 'knowledge' }] }],
  }, { cwd, now: () => new Date() })
  await tools.kpDefineModels.execute({
    kpId: 'kp-1',
    models: [{ id: 'm1', type: 'discriminative', concept: '条件判断', reference: '必须同时满足两个前提' }],
  }, { cwd, now: () => new Date() })

  const routes = new Map()
  registerLearningApi({
    effect: (fn) => fn(),
    connection: { fetch: { register: (route) => routes.set(route.path, route) } },
    sessions: { get: (id) => id === 'known' ? { header: { cwd, agentPreset: 'learn-tutor' } } : null },
  }, { readOutline, saveOutline })

  const post = (action, body) => routes.get(`/api/learn-anything/${action}`).fetch(new Request(`http://localhost/api/learn-anything/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'known', ...body }),
  }))

  const checkRes = await post('target/check', { kpId: 'kp-1', modelId: 'm1', statement: '因为条件齐全所以成立，除非缺少前提。' })
  assert.equal(checkRes.status, 200)
  const checkJson = await checkRes.json()
  assert.equal(checkJson.ok, true)
  assert.equal(checkJson.value.mode, 'heuristic')

  const settingsRead = await (await post('settings/read', {})).json()
  assert.equal(settingsRead.ok, true)
  assert.equal(settingsRead.value.preferences.ui.compactQuiz, false)

  const badSettingsSave = await post('settings/save', { preferences: { decision: { apiKey: 'should-fail' } } })
  assert.equal(badSettingsSave.status, 400)

  const settingsSave = await post('settings/save', { preferences: { ui: { compactQuiz: true } } })
  assert.equal(settingsSave.status, 200)
  assert.equal((await settingsSave.json()).value.preferences.ui.compactQuiz, true)

  const settingsTest = await post('settings/test', { decision: {} })
  assert.equal(settingsTest.status, 400)

  const currentOutline = (await (await post('outline/read', {})).json()).value
  const lockOutline = await post('outline/save', {
    expected: currentOutline.revision,
    chapters: currentOutline.view.chapters,
    status: 'active',
  })
  assert.equal(lockOutline.status, 200)
  assert.equal((await lockOutline.json()).value.view.status, 'active')
})

test('Stage 3A: kpFreshness classifies due/fading/fresh, excludes skipped, and populates outlineView/courseGet/readOutline', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-fresh-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const now = new Date('2026-12-08T12:00:00.000Z')

  await tools.courseSave.execute({
    goal: '记忆保鲜',
    status: 'active',
    chapters: [{
      title: '第一章',
      kps: [
        { id: 'kp-due', title: '混合到期', kind: 'knowledge' },
        { id: 'kp-fad', title: '即将淡忘', kind: 'knowledge' },
        { id: 'kp-ok', title: '稳定记忆', kind: 'information' },
        { id: 'kp-skip', title: '已跳过', kind: 'knowledge' },
      ],
    }],
  }, { cwd, now: () => now })

  await tools.kpDefineModels.execute({
    kpId: 'kp-due',
    models: [
      { id: 'm1', type: 'discriminative', concept: 'C1', reference: 'ref1' },
      { id: 'm2', type: 'discriminative', concept: 'C2', reference: 'ref2' },
    ],
  }, { cwd, now: () => now })

  const kpSkipRec = await store.requireKp(cwd, 'kp-skip')
  kpSkipRec.skipped = true
  await store.writeJson(store.paths(cwd).kp('kp-skip'), kpSkipRec)

  const reviews = emptyReviews()
  reviews.cards['kp-due/m1'] = { kpId: 'kp-due', modelId: 'm1', card: { due: '2026-12-20T00:00:00.000Z' } }
  reviews.cards['kp-due/m2'] = { kpId: 'kp-due', modelId: 'm2', card: { due: '2026-12-08T08:00:00.000Z' } }
  reviews.cards['kp-fad'] = { kpId: 'kp-fad', modelId: 'm-missing', card: { due: '2026-12-10T00:00:00.000Z' } }
  await tools.kpDefineModels.execute({
    kpId: 'kp-fad',
    models: [{ id: 'm-fad', type: 'discriminative', concept: 'F', reference: 'refF' }],
  }, { cwd, now: () => now })
  delete reviews.cards['kp-fad']
  reviews.cards['kp-fad/m-fad'] = { kpId: 'kp-fad', modelId: 'm-fad', card: { due: '2026-12-10T00:00:00.000Z' } }
  reviews.cards['kp-ok'] = { kpId: 'kp-ok', card: { due: '2026-12-20T00:00:00.000Z' } }
  reviews.cards['kp-skip/m-x'] = { kpId: 'kp-skip', modelId: 'm-x', card: { due: '2026-12-01T00:00:00.000Z' } }
  await store.writeJson(store.paths(cwd).reviews, reviews)

  const course = await store.requireCourse(cwd)
  const kps = await store.listKps(cwd)
  const freshMap = kpFreshness(reviews, course, kps, now)
  assert.equal(freshMap.get('kp-due'), 'due', 'worst urgency wins across multiple models')
  assert.equal(freshMap.get('kp-fad'), 'fading')
  assert.equal(freshMap.get('kp-ok'), 'fresh')
  assert.equal(freshMap.has('kp-skip'), false, 'skipped KP is excluded')

  const rendered = parseView(outlineView(course, kps, freshMap))
  const byId = new Map(rendered.chapters[0].kps.map((k) => [k.id, k]))
  assert.equal(byId.get('kp-due').freshness, 'due')
  assert.equal(byId.get('kp-fad').freshness, 'fading')
  assert.equal(byId.get('kp-ok').freshness, 'fresh')

  const viaTool = parseView(await tools.courseGet.execute({}, { cwd, now: () => now }))
  assert.equal(viaTool.chapters[0].kps[0].freshness, 'due')

  const viaOutlineRead = await readOutline(cwd)
  assert.ok(viaOutlineRead.view.chapters[0].kps.some((k) => k.id === 'kp-ok' && k.freshness === 'fresh'))
})

test('Stage 3B: targetMapView exposes history, exportTargetMarkdown builds notes without leaking reference, and legacy logs reject symlinks', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-export-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const now = () => new Date('2026-12-08T09:00:00.000Z')

  await tools.courseSave.execute({
    goal: '知识整理',
    status: 'active',
    chapters: [{ title: '第一章', kps: [{ id: 'kp-exp', title: '幂等接口', kind: 'knowledge', sources: ['https://example.com/idem'] }] }],
  }, { cwd, now })
  await tools.kpDefineModels.execute({
    kpId: 'kp-exp',
    models: [{ id: 'm-idem', type: 'discriminative', concept: '幂等', reference: 'PRIVATE-EXAMINER-REFERENCE-DO-NOT-EXPORT' }],
  }, { cwd, now })

  await tools.targetMapUpdate.execute(
    { kpId: 'kp-exp', modelId: 'm-idem', statement: '初版理解：两次返回状态码相同就算幂等。' },
    { cwd, now: () => new Date('2026-12-06T09:00:00.000Z'), userTexts: () => ['初版理解：两次返回状态码相同就算幂等。'] },
  )
  await tools.targetMapUpdate.execute(
    {
      kpId: 'kp-exp',
      modelId: 'm-idem',
      statement: '新版理解：重复调用对系统资源状态与副作用的结果完全等价。',
      annotation: '记住：只看 200 状态码不够。',
      addExamples: [{ polarity: 'neg', input: '连续 POST /orders', output: '生成两笔订单，非幂等' }],
    },
    { cwd, now, userTexts: () => ['新版理解：重复调用对系统资源状态与副作用的结果完全等价。'] },
  )
  await store.appendJsonl(store.paths(cwd).verifications, {
    id: 'v-pit', kpId: 'kp-exp', modelId: 'm-idem', verdict: 'wrong', attribution: 'missing-prereq', question: 'POST /orders 两次都返回 200 是否幂等？', at: now().toISOString(),
  })
  await store.appendJsonl(store.paths(cwd).diagnoses, {
    id: 'd-pit', kpId: 'kp-exp', modelId: 'm-idem', findings: [{ type: 'concept-confusion', evidence: '只看状态码' }], prescription: ['对比状态改变与响应码'], at: now().toISOString(),
  })

  const kp = await store.requireKp(cwd, 'kp-exp')
  const view = parseView(targetMapView(kp, await store.readJsonl(store.paths(cwd).verifications)))
  assert.equal(view.models[0].retrySummary.status, 'unconfirmed')
  assert.equal(view.models[0].history.length, 1)
  assert.equal(view.models[0].history[0].text, '初版理解：两次返回状态码相同就算幂等。')

  const log = store.paths(cwd).verifications
  const check = { kpId: 'kp-exp', modelId: 'm-idem', questionType: 'scenario', novel: true, at: now().toISOString() }
  await store.appendJsonl(log, { ...check, id: 'mis', verdict: 'wrong', question: '订单是否会重复创建？',
    answer: '【作答】判别\n· 原因 → 状态码相同 <b>不会</b>\n把握：稳\n提示：0 次\n（互动题 q1）',
    feedback: 'PRIVATE-EXAMINER-NOTE', evidence: evidence() })
  await store.appendJsonl(log, { ...check, id: 'assisted', retryOf: 'mis', verdict: 'correct', hintsUsed: 1,
    question: '新的场景', answer: '有可能', evidence: { ...evidence(), retryOf: 'mis' } })
  const after = parseView(targetMapView(kp, await store.readJsonl(log)))
  assert.deepEqual(after.models[0].retrySummary, {
    retryOf: 'mis', question: '订单是否会重复创建？', answer: '· 原因 → 状态码相同 <b>不会</b>', status: 'assisted',
    latest: { question: '新的场景', answer: '有可能' },
  })
  assert.doesNotMatch(JSON.stringify(after), /PRIVATE-EXAMINER/)
  const exported = await exportTargetMarkdown(cwd, 'kp-exp')
  assert.equal(exported.filename, 'kp-exp.md')
  assert.match(exported.markdown, /# 幂等接口/)
  assert.match(exported.markdown, /理解演进史/)
  assert.match(exported.markdown, /初版理解：两次返回状态码相同就算幂等。/)
  assert.match(exported.markdown, /新版理解：重复调用对系统资源状态与副作用的结果完全等价。/)
  assert.match(exported.markdown, /正反例整理/)
  assert.match(exported.markdown, /错题回看/)
  assert.match(exported.markdown, /辅助后做对 · 订单是否会重复创建/)
  assert.match(exported.markdown, /当时的回答 · 原因 → 状态码相同/)
  assert.doesNotMatch(exported.markdown, /PRIVATE-EXAMINER|<b>|互动题 q1|把握：稳/)
  assert.match(exported.markdown, /最近一题 · 新的场景\n  - 最近的回答 · 有可能/)
  assert.doesNotMatch(exported.markdown, /诊断|对比状态改变与响应码|概念混淆|只看状态码/)
  assert.ok(!exported.markdown.includes('PRIVATE-EXAMINER-REFERENCE-DO-NOT-EXPORT'))

  // Route test through ui.js
  const routes = new Map()
  registerLearningApi({
    effect: (fn) => fn(),
    connection: { fetch: { register: (route) => routes.set(route.path, route) } },
    sessions: { get: (id) => id === 'known' ? { header: { cwd, agentPreset: 'learn-tutor' } } : null },
  }, { readOutline, saveOutline })
  const routeRes = await routes.get('/api/learn-anything/target/export').fetch(new Request('http://localhost/api/learn-anything/target/export', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'known', kpId: 'kp-exp' }),
  }))
  assert.equal(routeRes.status, 200)
  const routeJson = await routeRes.json()
  assert.equal(routeJson.value.markdown, exported.markdown)

  // Legacy symlink guard rejects linked diagnoses.jsonl and reviews.json
  const legacyCwd = await mkdtemp(join(tmpdir(), 'learn-legacy-links-'))
  t.after(() => rm(legacyCwd, { recursive: true, force: true }))
  await mkdir(join(legacyCwd, '.learn', 'kp'), { recursive: true })
  await writeFile(join(legacyCwd, '.learn', 'course.json'), JSON.stringify({ version: 1, goal: 'G', status: 'active', chapters: [{ id: 'c1', title: 'C', kpIds: ['kp1'] }] }))
  await writeFile(join(legacyCwd, '.learn', 'kp', 'kp1.json'), JSON.stringify({ id: 'kp1', title: 'T', kind: 'knowledge', phase: 'build', mastery: 'none', models: [] }))
  await writeFile(join(legacyCwd, 'outside.txt'), '[]')
  await symlink(join(legacyCwd, 'outside.txt'), join(legacyCwd, '.learn', 'diagnoses.jsonl'))
  await assert.rejects(exportTargetMarkdown(legacyCwd, 'kp1'), /Linked learning data|ordinary unlinked/)
  await rm(join(legacyCwd, '.learn', 'diagnoses.jsonl'))
  await symlink(join(legacyCwd, 'outside.txt'), join(legacyCwd, '.learn', 'reviews.json'))
  await assert.rejects(readOutline(legacyCwd), /Linked learning data|ordinary unlinked/)
})

test('the shared DSH service is used when provided and its absence disables decisions', async () => {
  const calls = []
  const release = useGeminiDecisions({ decide: async (body, opts) => { calls.push({ body, aborted: opts.signal.aborted }); return { answers: { sanity: { noul: 0.97 } } } } })
  try {
    const result = await testDecisionConnection(null)
    assert.equal(result.ok, true)
    assert.equal(result.probability, 0.97)
    assert.equal(calls.length, 1)
    assert.deepEqual(Object.keys(calls[0].body).sort(), ['input', 'questions'])
  } finally { release() }
  assert.equal(await callDecisions({ input: 'x', questions: {}, config: {} }), null)
})

test('global preferences apply to workspaces; per-workspace overrides store only differences and can be reset', async () => {
  const home = await mkdtemp(join(tmpdir(), 'learn-global-'))
  const cwd = await mkdtemp(join(tmpdir(), 'learn-ws-'))
  const previous = process.env.LEARN_ANYTHING_HOME
  process.env.LEARN_ANYTHING_HOME = home
  try {
    await saveGlobalPreferences({ decision: { enabled: true, threshold: 0.9 }, ui: { compactQuiz: true } })
    assert.equal((await readGlobalPreferences()).decision.threshold, 0.9)
    let effective = await readPreferences(cwd)
    assert.equal(effective.decision.enabled, true)
    assert.equal(effective.ui.compactQuiz, true)
    let view = await readSettingsView(cwd)
    assert.equal(view.override, false)

    await savePreferences(cwd, { ui: { compactQuiz: false } })
    assert.deepEqual(JSON.parse(await readFile(preferencesPath(cwd), 'utf8')), { version: 1, ui: { compactQuiz: false } })
    await saveGlobalPreferences({ decision: { threshold: 0.8 } })
    effective = await readPreferences(cwd)
    assert.equal(effective.decision.threshold, 0.8, 'non-overridden values follow global')
    assert.equal(effective.ui.compactQuiz, false)
    view = await readSettingsView(cwd)
    assert.equal(view.override, true)
    assert.equal(view.global.ui.compactQuiz, true)
    assert.equal((await readSettingsView(null)).scope, 'global')

    await resetPreferences(cwd)
    assert.equal((await readPreferences(cwd)).ui.compactQuiz, true)
    assert.equal((await readSettingsView(cwd)).override, false)
    assert.ok(!JSON.stringify(await readFile(join(home, 'preferences.json'), 'utf8')).includes('apiKey'))
  } finally {
    if (previous === undefined) delete process.env.LEARN_ANYTHING_HOME; else process.env.LEARN_ANYTHING_HOME = previous
    await rm(home, { recursive: true, force: true }); await rm(cwd, { recursive: true, force: true })
  }
})

test('global settings follow DSH_HOME unless LEARN_ANYTHING_HOME overrides it', async () => {
  const { globalPreferencesDir } = await import('../src/host/settings.js')
  const oldHome = process.env.DSH_HOME, oldLearn = process.env.LEARN_ANYTHING_HOME
  try {
    delete process.env.LEARN_ANYTHING_HOME
    process.env.DSH_HOME = '/tmp/synthetic-dsh-home'
    assert.equal(globalPreferencesDir(), '/tmp/synthetic-dsh-home/corilo-learn-anything')
    process.env.LEARN_ANYTHING_HOME = '/tmp/synthetic-tutor-home'
    assert.equal(globalPreferencesDir(), '/tmp/synthetic-tutor-home')
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome
    if (oldLearn === undefined) delete process.env.LEARN_ANYTHING_HOME; else process.env.LEARN_ANYTHING_HOME = oldLearn
  }
})
