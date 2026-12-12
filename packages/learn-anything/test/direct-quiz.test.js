import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DELEGATES, delegateTool } from '../src/host/delegates.js'
import { quizShowTool } from '../src/host/quiz.js'
import { parseView } from '../src/host/render.js'
import { clearSessionPool, findPooledQuestion, shownExaminerQuestion } from '../src/host/question-pool.js'

const question = '该店有两笔订单来自同一人。如何统计顾客数？'
const ui = 'root = Quiz("日结", "transfer", [Reason("你的方法")], 2)'
const generated = ['【题目】' + question, '【题型】transfer', '【难度】2', '【标准答案】PRIVATE KEY',
  '【判分要点】PRIVATE RUBRIC', '【互动】', '```openui-lang', ui, '```'].join('\n')

function setup(t, text = generated, stopReason = 'completed') {
  const session = { id: randomUUID(), header: { cwd: process.cwd() } }
  t.after(() => clearSessionPool(session.id))
  const calls = []
  const controller = new AbortController()
  const examiner = delegateTool({
    async startActivation(request) {
      calls.push(request)
      return { result: Promise.resolve({ stopReason, output: [{ type: 'text', text }] }) }
    },
  }, 'spawn', DELEGATES.find(item => item.name === 'examiner'))
  const show = (args = {}, context = {}) => quizShowTool.execute({ examinerPrompt: '出一道关于去重的新题', ...args },
    { agent: { session }, signal: controller.signal, ...context }, examiner)
  return { show, session, calls, controller }
}

test('immediate display delegates once and binds only the public card to a session-private key', async t => {
  const { show, session, calls } = setup(t)
  const sources = ['https://example.org/receipt']
  const result = await show({ sources, reasoningEffort: 'high' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].agentPreset, 'learn-examiner')
  assert.equal(calls[0].agentOptions.reasoningEffort, 'high')
  assert.ok(calls[0].prompt[0].text.includes(sources[0]))
  const view = parseView(result)
  assert.equal(view.question, question)
  assert.equal(view.ui, ui)
  assert.deepEqual(view.sources, sources)
  assert.match(result, /questionType="transfer"/)
  assert.doesNotMatch(result, /PRIVATE|examinerRef|出一道关于去重的新题/)
  assert.equal(findPooledQuestion(session.id, 2), null)
  assert.equal(shownExaminerQuestion(session.id, view.id).output, 'PRIVATE KEY')
  assert.equal(shownExaminerQuestion('other', view.id), undefined)
  assert.equal(shownExaminerQuestion(session.id, 'different'), undefined)
})

test('invalid or incomplete direct generations cannot display, expose a private block, or prime a later question', async t => {
  for (const [output, stop] of [
    [generated, 'aborted'], ['【判定】PRIVATE'], [generated.replace('【标准答案】', '')],
    [generated.replace(ui, 'broken')], [generated.replace('你的方法', '【标准答案】PRIVATE')],
    [generated.replace('"transfer"', '"predict"')], [generated + '\n【标准答案】PRIVATE'],
  ]) {
    const { show, calls, session } = setup(t, output, stop)
    await assert.rejects(show(), error => !error.message.includes('PRIVATE') && /未展示/.test(error.message))
    assert.equal(calls[0].agentOptions.reasoningEffort, 'low')
    assert.equal(findPooledQuestion(session.id, 2), null)
  }
})

test('only a successful standalone direct question can conclude the turn', async t => {
  const { session, show } = setup(t)
  const call = { id: 'q', name: 'quiz_show', type: 'tool-call' }
  const other = { ...call, name: 'progress_get', id: 'p' }
  const start = { type: 'turn/start' }
  const message = (...content) => ({ type: 'assistant/message', data: { content } })
  let finished = 0
  const context = { callId: 'q', concludeTurn() { finished++ } }
  for (const events of [
    [message(call)], [start, message(other), message(call)], [start, message(call, other)],
    [start, message(other)], [start, { type: 'turn/end' }, message(call)],
  ]) {
    Object.assign(session, { seq: events.length, eventAt: i => events[i] })
    await show({}, context)
  }
  const single = [start, message(call), { type: 'tool/call', data: { callId: 'q' } }]
  Object.assign(session, { seq: single.length, eventAt: i => single[i] })
  await show({}, { ...context, parent: Symbol() })
  await assert.rejects(show({ question }, context))
  assert.equal(finished, 0)
  await show({}, context)
  assert.equal(finished, 1)
})

test('practice, mixed inputs, missing sources and cancellation stop before delegation', async t => {
  const { show, calls, controller } = setup(t)
  for (const args of [{ purpose: 'practice' }, { question }, { ui }, { examinerRef: 'not-a-receipt' },
    { examinerPrompt: '   ' }, { sources: ['not-a-real-source'] }]) {
    await assert.rejects(show(args))
  }
  controller.abort()
  await assert.rejects(show(), { name: 'AbortError' })
  assert.equal(calls.length, 0)
  await assert.rejects(quizShowTool.execute({ examinerPrompt: 'new task' }), /独立考官不可用/)
})
