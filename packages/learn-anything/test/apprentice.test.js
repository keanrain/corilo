import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { transformSync } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { apply as applyHost, Config } from '../src/host/index.js'
import {
  apprenticeCard, composeNoteExplanation, formatApprenticeText, quoteInExplanation, runApprentice,
} from '../src/host/apprentice.js'
import { runSubagentJson } from '../src/host/subagent-json.js'
import { withDecisionConfig } from '../src/host/gemini-service.js'

const jsx = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context)
    return { format: 'module', shortCircuit: true, source: transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'jsx' }).code }
  },
})
const { ApprenticeCard, apprenticeCardDefinition } = await import('../src/client/apprentice.jsx')
const { NotesView } = await import('../src/client/notes.jsx')
jsx.deregister()

const zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
const en = JSON.parse(readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8'))
const t = (key, args = {}) => (zh[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(args[k] ?? ''))
const render = (Component, props) => renderToStaticMarkup(createElement(Component, { t, ...props }))

const NOTE = 'COUNT(*) 数表里一共有多少行。COUNT(列) 数这一列的值。'
const TASK = 'amount 列依次是 10、NULL、20。SELECT COUNT(amount) 是多少？'
const EXPERT_ANSWER = '2（COUNT(列) 跳过 NULL）'
const agentFor = (cwd, header = {}) => ({ id: 'tutor', session: { id: 'tutor', header: { cwd, origin: 'main', ...header } } })

/** Scripted spawn provider: routes by label prefix, records specs, tracks dispose. */
function scriptedSubagents(script) {
  const specs = []
  const disposed = []
  return {
    specs, disposed,
    getProvider: () => ({ capabilities: {} }),
    async startActivation(spec) {
      specs.push(spec)
      const key = spec.label.split(':')[0]
      const out = script[key]
      return {
        childId: spec.childId,
        result: typeof out === 'function' ? out(spec) : out instanceof Error ? Promise.reject(out) : Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: JSON.stringify(out) }],
        }),
        async dispose() { disposed.push(key) },
      }
    },
  }
}

const attemptGap = {
  steps: [
    { text: 'COUNT(列) 数这一列的值', basis: 'note', quote: 'COUNT(列) 数这一列的值' },
    { text: 'NULL 算不算值？讲解没说', basis: 'guess', quote: '' },
    { text: 'NULL 会被跳过', basis: 'note', quote: 'NULL 不计数' },
  ],
  answer: '不确定：2 或 3', confidence: 'low', gaps: ['老师没教我：NULL 算不算这一列的值？'],
}
const judgeGap = {
  expertAnswer: EXPERT_ANSWER, unsupportedSteps: [],
  noteGaps: [{ text: '笔记缺少：COUNT(列) 会跳过 NULL', severity: 'must' }, { text: '可以补充 COUNT(DISTINCT)', severity: 'consider' }],
  verdict: 'gap_exposed',
}

test('quote check and note composition', () => {
  assert.equal(quoteInExplanation('COUNT(列) 数这一列的值', NOTE), true)
  assert.equal(quoteInExplanation('COUNT(列)  数这一列的值。', NOTE), true, 'spacing/punctuation ignored')
  assert.equal(quoteInExplanation('NULL 不计数', NOTE), false)
  assert.equal(quoteInExplanation('值', NOTE), false, 'single characters are not quotes')
  assert.equal(composeNoteExplanation({ intuition: ' 核心 ', entries: [{ text: 'a' }, { text: ' ' }] }), '核心\n- a')
})

test('procedural run: apprentice then note-aware audit; fabricated quote flagged; card hides expert answer', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'la-appr-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const subagents = scriptedSubagents({ Apprentice: attemptGap, Audit: judgeGap })
  const result = await runApprentice({ subagents, agent: agentFor(cwd), cwd, kpTitle: 'COUNT 与 NULL', explanation: NOTE, task: TASK, domain: 'procedural' })

  assert.equal(result.mode, 'apprentice')
  assert.equal(result.audit, 'expert')
  assert.deepEqual(subagents.specs.map(s => s.label.split(':')[0]), ['Apprentice', 'Audit'], 'no blind expert for procedural')
  assert.ok(subagents.specs.every(s => s.provider === 'spawn' && s.maxDepth === 1 && s.outputSchema === undefined), 'bounded spawn without removed outputSchema')
  assert.ok(subagents.specs.every(s => /JSON Schema/.test(s.prompt[0].text)), 'JSON schema guidance embedded in child prompt')
  assert.deepEqual(subagents.disposed.sort(), ['Apprentice', 'Audit'])
  assert.match(subagents.specs[0].prompt[0].text, /还没学过本节知识点「COUNT 与 NULL」/)
  assert.doesNotMatch(subagents.specs[0].prompt[0].text, /专家/, 'apprentice never sees expert material')
  assert.match(subagents.specs[1].prompt[0].text, /【学徒作答】/)
  assert.equal(result.attempt.steps[2].quoteOk, false)
  assert.deepEqual(result.unsupported, [{ index: 2, reason: '引用的句子不在讲解里' }])
  // Note-aware audit never tiers: everything it reports is must-fix.
  assert.deepEqual(result.judge.must, ['笔记缺少：COUNT(列) 会跳过 NULL', '可以补充 COUNT(DISTINCT)'])
  assert.deepEqual(result.judge.consider, [])

  const card = apprenticeCard({ kpId: 'count', kpTitle: 'COUNT 与 NULL', task: TASK, source: 'learner', result })
  assert.equal(JSON.stringify(card).includes(EXPERT_ANSWER), false, 'learner card never carries the expert answer')
  assert.deepEqual(card.unsupported, [2])
  const text = formatApprenticeText({ kpTitle: 'COUNT 与 NULL', source: 'learner', result })
  assert.match(text, /仅导师可见的专家答案（不要直接告诉学习者）：2/)
  assert.match(text, /不会写入学习记录/)
  assert.match(text, /引用不在讲解中/)
})

test('craft run: blind expert in parallel, never sees the note; audit tiers gaps', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'la-appr-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  let expertStarted = false
  let apprenticeSawExpertStart = false
  const subagents = scriptedSubagents({
    Apprentice: () => new Promise(resolve => setTimeout(() => {
      apprenticeSawExpertStart = expertStarted
      resolve({ structured: { steps: [{ text: '礼貌说明原因', basis: 'note', quote: '错误提示要礼貌' }], answer: '很抱歉，付款被拒绝。', confidence: 'high', gaps: [] } })
    }, 20)),
    Expert: spec => { expertStarted = true; return Promise.resolve({ structured: { expertAnswer: '付款被银行拒绝，请换一张卡或联系发卡行。', keyRules: ['告诉用户下一步可以做什么'] } }) },
    Audit: { expertAnswer: 'x', unsupportedSteps: [], noteGaps: [{ text: '笔记缺少：下一步行动', severity: 'must' }, { text: '可加客服入口', severity: 'consider' }], verdict: 'gap_exposed' },
  })
  const result = await runApprentice({ subagents, agent: agentFor(cwd), cwd, kpTitle: '错误提示', explanation: '错误提示要礼貌，并说明出了什么问题。', task: '改写“支付失败”', domain: 'craft' })
  assert.equal(result.audit, 'blind_expert')
  assert.equal(apprenticeSawExpertStart, true, 'expert ran concurrently with the apprentice')
  const expertSpec = subagents.specs.find(s => s.label.startsWith('Expert'))
  assert.doesNotMatch(expertSpec.prompt[0].text, /错误提示要礼貌/, 'blind expert never sees the explanation')
  assert.match(subagents.specs.find(s => s.label.startsWith('Audit')).prompt[0].text, /告诉用户下一步可以做什么/)
  assert.deepEqual(result.judge.must, ['笔记缺少：下一步行动'])
  assert.deepEqual(result.judge.consider, ['可加客服入口'])
})

test('degradation: no provider, failing audit, invalid output, parent abort', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'la-appr-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const base = { cwd, kpTitle: 'K', explanation: NOTE, task: TASK, domain: 'conceptual' }

  const none = await runApprentice({ ...base, subagents: null, agent: agentFor(cwd) })
  assert.deepEqual(none, { mode: 'unavailable', reason: 'subagents_unavailable' })
  assert.match(formatApprenticeText({ kpTitle: 'K', source: 'note', result: none }), /改为当面教回/)
  const nested = await runApprentice({ ...base, subagents: scriptedSubagents({}), agent: agentFor(cwd, { origin: 'subagent' }) })
  assert.equal(nested.reason, 'subagents_unavailable', 'never spawns from a subagent')

  const auditDown = scriptedSubagents({ Apprentice: attemptGap, Audit: new Error('busy') })
  const partial = await runApprentice({ ...base, subagents: auditDown, agent: agentFor(cwd) })
  assert.equal(partial.mode, 'apprentice')
  assert.equal(partial.judge, null)
  assert.equal(partial.judgeReason, 'subagent_error')
  assert.deepEqual(partial.unsupported.map(s => s.index), [2], 'host quote check still applies without audit')
  assert.deepEqual(auditDown.disposed.sort(), ['Apprentice', 'Audit'])

  const garbage = await runApprentice({ ...base, subagents: scriptedSubagents({ Apprentice: { nope: 1 } }), agent: agentFor(cwd) })
  assert.deepEqual(garbage, { mode: 'unavailable', reason: 'invalid_subagent_output' })

  const parent = new AbortController()
  const hanging = scriptedSubagents({ Apprentice: () => new Promise(() => {}) })
  const pending = runApprentice({ ...base, subagents: hanging, agent: agentFor(cwd), signal: parent.signal })
  setTimeout(() => parent.abort(new DOMException('stop', 'AbortError')), 10)
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(hanging.disposed, ['Apprentice'])

  const slow = await runSubagentJson({
    subagents: scriptedSubagents({ Slow: () => new Promise(() => {}) }), agent: agentFor(cwd), cwd,
    label: 'Slow: x', promptText: 'p', schema: {}, timeoutMs: 15,
  })
  assert.deepEqual(slow, { ok: false, reason: 'timeout' })

  const decisionService = {
    async decide() {
      return {
        answers: {
          leaked_outside_knowledge: { noul: 0.86 },
          explanation_has_gap: { noul: 0.2 },
        },
      }
    },
  }
  const fallbackAuditDown = scriptedSubagents({ Apprentice: attemptGap, Audit: new Error('busy') })
  const withFallback = await withDecisionConfig({ enabled: true, service: decisionService }, () =>
    runApprentice({ ...base, subagents: fallbackAuditDown, agent: agentFor(cwd) }),
  )
  assert.equal(withFallback.judge, null)
  assert.equal(withFallback.decisionAudit?.verdict, 'leaked')
  assert.equal(withFallback.decisionAudit?.expertAnswer, undefined)
  const card = apprenticeCard({ kpId: 'k', kpTitle: 'K', task: TASK, source: 'note', result: withFallback })
  assert.equal(card.audited, false)
  assert.deepEqual(card.must, withFallback.decisionAudit.must)
  assert.match(formatApprenticeText({ kpTitle: 'K', source: 'note', result: withFallback }), /轻量决策复核兜底（leaked）/)
})

test('host tool: registered for tutors, reads note, routes by course domain, emits learner-safe meta', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'la-appr-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const subagents = scriptedSubagents({ Apprentice: attemptGap, Expert: { expertAnswer: EXPERT_ANSWER, keyRules: ['跳过 NULL'] }, Audit: judgeGap })
  const tools = new Map()
  const disposers = []
  const ctx = {
    subagents,
    get: key => ctx[key],
    tools: { register: tool => tools.set(tool.name, tool), guard() {} },
    systemPrompt: { section() {} },
    sessionProjections: { register() {} },
    connection: { fetch: { register() {} } },
    logger: () => ({ warn() {} }),
    effect(setup) { const d = setup(); if (typeof d === 'function') disposers.push(d) },
    inject() {},
  }
  t.after(() => { while (disposers.length) disposers.pop()() })
  await applyHost(ctx, Config({}))
  const session = { id: 'tutor', header: { cwd, agentPreset: 'learn-tutor' } }
  const call = (name, args, header = {}) => tools.get(name).execute(args, {
    agent: { id: 'tutor', session: { ...session, header: { ...session.header, ...header } } }, callId: 'c' + Math.random(), signal: new AbortController().signal,
  })

  await call('learn_map', { action: 'save', goal: '学会 SQL 计数', domain: 'craft', chapters: [{ title: '聚合', kps: [{ id: 'count', title: 'COUNT 与 NULL' }] }] })
  const empty = await call('learn_apprentice', { kpId: 'count', task: TASK })
  assert.match(empty.text, /还没有可交给学徒的讲解/)
  assert.equal(subagents.specs.length, 0, 'no spawn without an explanation')
  assert.equal(empty.apprentice, undefined)

  await call('learn_note', { action: 'save', kpId: 'count', intuition: NOTE })
  const viaNote = await call('learn_apprentice', { kpId: 'count', task: TASK })
  assert.match(viaNote.text, /讲解来源：学习记录/)
  assert.ok(subagents.specs.some(s => s.label.startsWith('Expert')), 'craft course domain selects the blind expert')
  const meta = tools.get('learn_apprentice').output.presentationMeta({}, viaNote)
  assert.equal(meta.learnApprentice.kpId, 'count')
  assert.equal(meta.learnApprentice.source, 'note')
  assert.equal(JSON.stringify(meta).includes(EXPERT_ANSWER), false)
  assert.match(subagents.specs.find(s => s.label.startsWith('Apprentice')).prompt[0].text, /COUNT\(列\) 数这一列的值/)

  subagents.specs.length = 0
  const viaWords = await call('learn_apprentice', { kpId: 'count', task: TASK, explanation: '我的原话：NULL 不计数', domain: 'procedural' })
  assert.match(viaWords.text, /讲解来源：学习者原话/)
  assert.equal(subagents.specs.some(s => s.label.startsWith('Expert')), false, 'domain override wins')
  assert.match(subagents.specs[0].prompt[0].text, /我的原话：NULL 不计数/)
  assert.equal(viaWords.apprentice.steps[2].quoteOk, true, 'quote verified against the explanation actually given')

  await assert.rejects(call('learn_apprentice', { kpId: 'count', task: '' }), /task is required/)
  await assert.rejects(call('learn_apprentice', { kpId: 'count', task: TASK, explanation: 'x'.repeat(4001) }), /limited to 4000/)
  await assert.rejects(call('learn_apprentice', { kpId: 'count', task: TASK }, { origin: 'subagent' }), /tutor workspace is required/)
  const reviews = await call('learn_review', { action: 'due' })
  assert.doesNotMatch(reviews.text, /count.*(independent|transfer)/, 'apprentice runs never record evidence')
})

test('client: chat card and notes button', () => {
  const event = { type: 'tool/result', surfaceOp: 'append', seq: 7, data: { meta: { learnApprentice: { kpId: 'k' } } } }
  assert.deepEqual(apprenticeCardDefinition.match(event), { id: '7', role: 'start' })
  assert.equal(apprenticeCardDefinition.match({ ...event, data: { meta: {} } }), null)

  const html = render(ApprenticeCard, { data: {
    kpId: 'k', kpTitle: 'COUNT 与 NULL', task: TASK, source: 'note', mode: 'apprentice', confidence: 'low', answer: '不确定',
    steps: [{ text: 'a', basis: 'note', quote: 'q', quoteOk: true }, { text: 'b', basis: 'guess', quote: '' }, { text: 'c', basis: 'note', quote: 'zz', quoteOk: false }],
    questions: ['老师没教我：NULL？'], must: ['补 NULL 规则'], consider: ['DISTINCT'], unsupported: [2], audited: true,
  } })
  assert.match(html, /学徒试做「COUNT 与 NULL」 · 用你的学习记录/)
  assert.match(html, /data-basis="guess"/)
  assert.match(html, /data-suspect="true"[^>]*>.*这一步是学徒自己脑补的，你刚才还没讲到/)
  assert.match(html, /学徒想问你/)
  assert.match(html, /你的讲解里还可以补上/)
  assert.match(html, /<details[^>]*data-kind="consider"><summary>专家还会考虑（可选，1 条）/)
  assert.match(html, /学徒卡住的地方/)
  assert.match(render(ApprenticeCard, { data: { kpId: 'k', kpTitle: 'K', mode: 'unavailable', reason: 'timeout' } }), /换导师当学生听你讲吧/)

  for (const key of Object.keys(zh).filter(k => k.startsWith('apprentice.') || k === 'prompt.teachApprentice' || k === 'tool.learnApprentice')) {
    assert.ok(en[key], `en locale has ${key}`)
  }

  const course = { chapters: [{ id: 'c', title: 'C', kps: [{ id: 'k', title: 'K' }] }] }
  const doc = view => ({ view, base: { revision: 'r' } })
  const view = { kpId: 'k', title: 'K', intuition: '我的直觉', entries: [], sources: [], servesCriteria: [] }
  const sent = []
  const ready = render(NotesView, { doc: doc(view), course, sessionId: 's', prompt: text => sent.push(text), openNote() {}, goBack() {} })
  assert.match(ready, /data-action="teach-apprentice"(?![^>]*disabled)/)
  const emptyNote = render(NotesView, { doc: doc({ ...view, intuition: '' }), course, sessionId: 's', prompt() {}, openNote() {}, goBack() {} })
  assert.match(emptyNote, /data-action="teach-apprentice"[^>]*disabled/)
  assert.match(emptyNote, /先在对话里记下/)
  const stale = render(NotesView, { doc: { ...doc(view), error: new Error('read failed') }, course, sessionId: 's', prompt() {}, openNote() {}, goBack() {} })
  assert.match(stale, /data-action="teach-apprentice"[^>]*disabled/)
  const busy = render(NotesView, { doc: doc(view), course, sessionId: 's', prompt: null, openNote() {}, goBack() {} })
  assert.match(busy, /data-action="teach-apprentice"[^>]*disabled/)
  const prompt = t('prompt.teachApprentice', { kpId: 'internal-id', title: 'K' })
  assert.match(prompt, /「K」.*只看我的学习记录/)
  assert.doesNotMatch(prompt, /internal-id|learn_apprentice/)
})
