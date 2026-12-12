import { test } from 'node:test'
import assert from 'node:assert/strict'
import { answerEvidence, assessAnswer, examinerHistory } from '../src/host/assessment.js'
import { marker } from '../src/host/render.js'

const question = '怎样合并不同日期同一个用户的订单？'
const ui = 'root = Quiz("计数", "transfer", [Reason("方法")], 3)'
const target = { kpId: 'k0', modelId: 'm' }
const assistant = text => ({ type: 'assistant/message', data: { content: [{ type: 'text', text }] } })
const user = text => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
const call = (name, callId, args = {}) => ({ type: 'tool/call', data: { name, callId, arguments: JSON.stringify(args) } })
const result = (callId, text) => ({ type: 'tool/result', data: { message: { source: { callId }, content: [{ type: 'text', text }] } } })
const card = (id, question) => [call('quiz_show', id), result(id, marker({ view: 'quiz', id, question, purpose: 'verify', ui }))]
const session = events => ({ id: 'synthetic', seq: events.length, reads: 0, eventAt(i) { this.reads++; return events[i] } })

test('400 prior quizzes across 40 knowledge points require one session pass, including on fallback', async () => {
  const events = [], expected = []
  for (let i = 0; i < 400; i++) {
    const previous = `案例 ${i} 有多笔付款，说明怎样按人计数。`
    events.push(call('kp_get', 'kp' + i, { kpId: 'k' + (i % 40) }), result('kp' + i, 'OK'),
      assistant('先确定观察对象，再判断是否有重复。'), ...card('q' + i, previous), user('先按人去重，再数人数。'))
    if (i % 40 === 0) expected.push({ question: previous, ui })
  }
  events.push(...card('last', question), user('先按用户分组。'))
  const log = session(events)
  let attempts = 0
  const resultGrade = await assessAnswer(log, { question }, { target, records: [] }, async ({ prompt }) => {
    assert.equal(attempts, 1)
    const data = JSON.parse(prompt.slice(prompt.lastIndexOf('\n\n') + 2))
    assert.deepEqual(data.sessionQuestions, expected)
    assert.equal(data.priorTeaching.length, 10)
    assert.equal(data.historyComplete, true)
    return JSON.stringify({ verdict: 'correct', questionType: 'transfer', difficulty: 3, novel: true,
      explainedRule: true, feedback: '方法正确。', output: '按用户分组。' })
  }, { fastAssess: ({ input }) => {
    attempts++
    assert.deepEqual(input.priorQuestions, expected)
    return null
  } })
  assert.equal(resultGrade.evidence.questionSeq, 2401)
  assert.equal(log.reads, 2403)
})

test('later displays and quoted stems stay outside the answered card’s exact history budget', () => {
  const prior = { question: '以前的题', ui }
  const remaining = 24000 - JSON.stringify(prior).length - 2 // JSON string quotes
  for (const extra of [0, 1]) {
    const text = 'x'.repeat(remaining + extra)
    const events = [assistant(text), ...card('one', prior.question), ...card('two', prior.question),
      ...card('current', question), assistant(question), user('先按用户分组。'),
      assistant('y'.repeat(25000)), ...card('next', '还没作答的题')]
    const log = session(events)
    const evidence = answerEvidence(log, question, target)
    assert.equal(log.reads, log.seq)
    assert.equal(evidence.evidence.questionSeq, 6)
    assert.equal(evidence.historyComplete, !extra)
    assert.deepEqual(evidence.priorTeaching, [text])
    assert.deepEqual(evidence.priorQuestions, extra ? [] : [prior])
    assert.deepEqual(examinerHistory(log, 6, target), {
      priorTeaching: [text], priorQuestions: extra ? [] : [prior], historyComplete: !extra,
    })
  }
})

test('history overflow skips unused examples but still checks global repeats and duplicate evidence', async () => {
  const log = session([assistant('X'.repeat(25000)), assistant(question), user('按用户分组。')])
  const records = [{ kpId: 'other', question: '  ' + question }]
  const context = { target, records, get examples() { assert.fail('truncated history cannot use examples') } }
  let attempts = 0
  const run = () => assessAnswer(log, { question }, context, assert.fail, {
    fastAssess: ({ repeated, historyComplete, input }) => {
      attempts++
      assert.equal(repeated, true)
      assert.equal(historyComplete, false)
      return input
    },
  })
  const { evidence } = await run()
  records.push({ kpId: 'other', question: '另一道题', evidence })
  await assert.rejects(run(), /已记录/)
  assert.equal(attempts, 1)
})

test('pre-cancelled assessments do not read history or reach a grader', async () => {
  const log = session([assistant(question), user('按用户分组。')])
  await assert.rejects(assessAnswer(log, { question }, { target, records: [] }, assert.fail,
    { signal: AbortSignal.abort(), fastAssess: assert.fail }), { name: 'AbortError' })
  assert.equal(log.reads, 0)
})
