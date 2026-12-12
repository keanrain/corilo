import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assessAnswer, displayedQuestion } from '../src/host/assessment.js'
import { callDecisions, testDecisionConnection } from '../src/host/decision.js'
import { clearSessionPool, rememberGeneratedQuestion, shownExaminerQuestion } from '../src/host/question-pool.js'
import { quizShowTool } from '../src/host/quiz.js'
import { parseView } from '../src/host/render.js'
import { savePreferences } from '../src/host/settings.js'
import { formatQuizAnswer } from '../src/quiz/answer.js'
import { verified, clean } from '../src/host/mastery.js'

const question = '有 3 笔付款，同一人付了两次，另一个人付了一次。求付费人数并说明方法。'
const ui = 'root = Quiz("付款", "transfer", [Reason("方法")], 3)'
const generated = ['【题目】' + question, '【题型】transfer', '【难度】3', '【标准答案】按顾客去重后为两人',
  '【判分要点】人数与笔数要分开', '【互动】' + ui].join('\n')
const context = { target: { kind: 'knowledge', modelId: 'm', kpId: 'k', title: '计数' }, reference: '人数按身份去重',
  records: [{ question: '上次的题', modelId: 'm', kpId: 'k' }], examples: [{ input: '旧案例', output: '按人数' }] }
const grade = { verdict: 'partial', novel: true, explainedRule: false, feedback: '还缺一步', questionType: 'transfer', difficulty: 3, output: '两人' }
const high = { card_complete: { noul: .96 }, verdict: { choice: 'correct', confidence: .99 },
  novel: { noul: .96, confidence: .97 }, explained_rule: { noul: .96, confidence: .98 } }

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-ref-'))
  const events = []
  const session = { id: cwd, header: { cwd }, get seq() { return events.length }, eventAt: i => events[i] }
  const exec = { agent: { session } }
  t.after(async () => { clearSessionPool(session.id); await rm(cwd, { recursive: true, force: true }) })
  await savePreferences(cwd, { decision: { enabled: true } })
  const { ref } = rememberGeneratedQuestion(session.id, generated)
  async function show(args = { examinerRef: ref }) {
    const text = await quizShowTool.execute(args, exec)
    const view = parseView(text)
    events.push({ type: 'tool/call', data: { callId: 'c', name: 'quiz_show' } },
      { type: 'tool/result', data: { message: { source: { callId: 'c' }, content: text } } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: formatQuizAnswer({
        id: view.id, title: '付款', answers: [{ prompt: '方法', value: '按照人去重，所以只有两人。' }],
      }) } })
    return view
  }
  return { cwd, session, events, exec, ref, show }
}

test('an examiner reference is single-use, session-bound, and never adds the key or rubric to the card', async t => {
  const { exec, ref, show, session } = await setup(t)
  const args = { examinerRef: ref }
  await assert.rejects(quizShowTool.execute(args, { agent: { session: { id: 'elsewhere', header: exec.agent.session.header } } }), /过期/)
  for (const override of [{ sources: [] }, { ui }, { question }, { purpose: 'practice' }]) {
    await assert.rejects(quizShowTool.execute({ ...args, ...override }, exec), /覆盖/)
  }
  const view = await show()
  assert.equal(view.ui, ui)
  assert.equal(view.question, question)
  assert.doesNotMatch(JSON.stringify(view), /按顾客去重后|人数与笔数要分开/)
  assert.equal(shownExaminerQuestion(session.id, view.id).difficulty, 3)
  await assert.rejects(show(), /过期/)
  assert.equal(rememberGeneratedQuestion(session.id, generated + '\n【标准答案】冲突').ref, undefined)
})

test('a restored card can be identified by its real quiz event, but cannot inherit a fabricated key', async t => {
  const { cwd, events, session, show } = await setup(t)
  const view = await show()
  clearSessionPool(session.id)
  assert.equal(displayedQuestion(session, view.id).question, question)
  const args = { question, quizId: view.id, questionType: 'transfer', expected: { output: '自填答案' } }
  let calls = 0
  const service = { decide: async () => { calls++; return { answers: high } } }
  const result = await assessAnswer(session, args, context, async () => JSON.stringify(grade), { cwd, service })
  assert.equal(result.verdict, 'partial')
  assert.equal(calls, 0)
  await assert.rejects(assessAnswer(session, { ...args, quizId: 'stale' }, context, assert.fail, { cwd, service }), /题卡引用/)
  events[1].data.message.isError = true
  assert.equal(displayedQuestion(session, view.id), undefined)
  events[1].data.message.isError = false
  events[0].data.name = 'material_read'
  assert.equal(displayedQuestion(session, view.id), undefined)
})

test('one fast decision uses independent evidence, complete history and the real transfer threshold', async t => {
  const { cwd, session, show, events } = await setup(t)
  const view = await show({ ui, question }) // old tutor can still copy the exact visible fields
  const args = { quizId: view.id, question, questionType: 'transfer', expected: { output: 'fake' }, difficulty: 5 }
  const requests = []
  const service = { decide: async request => { requests.push(request); return { answers: high } } }
  const run = (overrides = {}) => assessAnswer(session, args, { ...context, ...overrides }, async () => JSON.stringify(grade), { cwd, service })
  const fast = await run()
  assert.equal(fast.evidence.assessor, 'decision')
  assert.equal(fast.difficulty, 3)
  assert.ok(verified(fast) && clean(fast))
  assert.equal(requests.length, 1)
  const { input, questions } = requests[0]
  assert.equal(JSON.parse(input).expectedOutput, '按顾客去重后为两人')
  assert.deepEqual(JSON.parse(input).priorQuestions, ['上次的题'])
  assert.deepEqual(JSON.parse(input).priorExamples, context.examples)
  assert.doesNotMatch(input, /fake/)
  assert.equal(Object.keys(questions).length, 4)
  await assert.rejects(run({ records: [fast] }), /重复/)
  assert.equal((await run({ examples: [{ input: 'x'.repeat(13000) }] })).verdict, 'partial')
  assert.equal(requests.length, 1)
  service.decide = async () => ({ answers: { ...high, verdict: { choice: 'correct', confidence: .91 } } })
  assert.equal((await run()).verdict, 'partial')
  service.decide = async () => ({ answers: high })
  events[2].data.content = events[2].data.content.replace('提示：0 次', '提示：1 次')
  assert.ok(!clean(await run()))
  await savePreferences(cwd, { decision: { fastGrading: false } })
  assert.equal((await run()).verdict, 'partial')
})

test('a saved fact can be recalled without inventing an explanation or asking about novelty', async t => {
  const { cwd, session, show } = await setup(t)
  const prompt = '我国的首都是哪座城市？'
  const view = await show({ question: prompt, ui: 'root = Quiz("首都", "recall", [Reason("城市")])' })
  session.eventAt(2).data.content = formatQuizAnswer({ id: view.id, title: '首都', answers: [{ prompt: '城市', value: '北京' }] })
  const target = { kind: 'information', title: '地理' }
  const reference = { prompt, answer: '北京' }
  let request
  const result = await assessAnswer(session, { question: prompt, questionType: 'recall' }, { target, reference, records: [] }, assert.fail,
    { cwd, service: { decide: async data => { request = data; return { answers: high } } } })
  assert.deepEqual(Object.keys(request.questions).sort(), ['card_complete', 'verdict'])
  assert.ok(verified(result) && clean(result))
  assert.equal(result.explainedRule, false)
})

test('a stalled adapter cannot hold the grading path, repeat timeouts or mask user cancellation', async t => {
  const { cwd, session, show } = await setup(t)
  await show()
  let calls = 0
  const service = { decide: () => { calls++; return new Promise(() => {}) } }
  const request = { input: 'test', questions: {}, service, config: { timeoutMs: 15 } }
  await assert.rejects(callDecisions(request), { name: 'TimeoutError' })
  assert.equal(await callDecisions(request), null)
  assert.equal(calls, 1)
  service.decide = async () => ({ answers: { sanity: { noul: .99 } } })
  await testDecisionConnection(cwd, {}, { service })
  assert.ok(await callDecisions(request))
  const controller = new AbortController()
  service.decide = () => { controller.abort(); return new Promise(() => {}) }
  let examinerCalls = 0
  await assert.rejects(assessAnswer(session, { question, questionType: 'transfer' }, context,
    async () => { examinerCalls++; return JSON.stringify(grade) }, { cwd, service, signal: controller.signal }), { name: 'AbortError' })
  assert.equal(examinerCalls, 0)
})
