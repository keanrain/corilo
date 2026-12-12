import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sqlLabTool } from '../src/host/tools/sql-lab.js'
import { SqlLabCard } from '../src/client/sql-lab.js'
import { answerEvidence, examinerHistory, isRuleStatement } from '../src/host/assessment.js'
import { parseView } from '../src/host/render.js'

const correct = "SELECT COUNT(DISTINCT customer_id) FROM orders WHERE status = 'paid'"
const wrong = "SELECT COUNT(*) FROM orders WHERE status = 'paid'"
const user = (content, kind = 'user') => ({ type: 'user/message', data: { source: { kind }, content } })
const tutor = (content) => ({ type: 'assistant/message', data: { content } })
const session = (events) => ({ id: 'synthetic', seq: events.length, eventAt: (i) => events[i] })
const run = (events, action = 'check', task) => sqlLabTool.execute({ action, task, sql: correct }, {
  callId: 'lab1', agent: { session: session(events) },
})

test('a task switch retains the same SQL meaning and binds the check to the submitted task', async () => {
  const orderSql = wrong
  const submitted = (task) => '【SQL 练习】\n任务：' + task + '\n' + orderSql
  const open = parseView(await run([], 'open', 'orders'))
  assert.equal(open.task, 'orders')
  assert.equal(open.rows[2].customer_id, null)
  assert.equal(open.result, undefined)
  const markup = (view) => renderToStaticMarkup(createElement(SqlLabCard, { view }))
  assert.match(markup(open), /有几笔已付款的订单？.*改数顾客.*<td>NULL<\/td>/)
  assert.match(markup({ view: 'sql-lab' }), /有几位不同的顾客付过款？.*改数订单/)

  const customer = parseView(await run([user(submitted('customers'))]))
  assert.equal(customer.result.passed, false)
  const order = parseView(await run([user(submitted('customers')), user(submitted('orders')), tutor(correct)]))
  assert.equal(order.task, 'orders')
  assert.equal(order.sql, orderSql)
  assert.equal(order.result.passed, true)
  assert.match(markup(order), /5 组样例均通过.*已付订单 3/)
  for (const text of [orderSql, '请核对这段查询\n```sql\n' + orderSql + '\n```']) {
    assert.equal(parseView(await run([user(text)], 'check', 'orders')).result.passed, true)
  }
  const guest = parseView(await run([user(submitted('orders').replace('*', 'customer_id'))]))
  assert.match(markup(guest), /一位游客付了一单.*查询返回 2 · 已付订单 3/)
})

test('unknown, conflicting and stale task markers fail closed without exposing SQL', async () => {
  await assert.rejects(run([], 'open', 'other'), /customers or orders/)
  const prefix = '【SQL 练习】\n'
  for (const [text, task] of [
    [prefix + wrong, 'orders'],
    [prefix + '任务：orders\n' + wrong, 'customers'],
    [prefix + '任务：other\n' + wrong, undefined],
    [prefix + '任务：orders\n任务：customers\n' + wrong, undefined],
    [prefix + '任务：orders\n', undefined],
  ]) {
    const view = parseView(await run([user(correct), user(text)], 'check', task))
    assert.equal(view.unavailable, true)
    assert.equal(view.result, undefined)
    assert.equal(view.sql, undefined)
  }
})

test('opening is unexecuted, checking uses only the latest learner SQL, independent of tool arguments', async () => {
  const opened = await run([user(correct)], 'open')
  assert.match(opened, /尚未执行/)
  assert.match(opened, /\[SQL 微实验\]\(learn-card:lab1\)/)
  assert.equal(parseView(opened).rows.length, 4)
  assert.equal(parseView(opened).result, undefined)
  for (const text of [wrong, '【SQL 练习】\n' + wrong, '这样行吗？\n```sql\n' + wrong + '\n```']) {
    const view = parseView(await run([user(correct), user(text), tutor(correct)]))
    assert.equal(view.sql, wrong)
    assert.equal(view.result.example.scenario, 'repeat')
    assert.equal(view.result.passed, false)
    assert.equal(view.result.checked, 2)
  }
  assert.ok(parseView(await run([user(correct)])).result.passed)
})

test('missing, outdated, ambiguous, invalid and non-user queries never produce a false check or echo private text', async () => {
  const code = '```sql\n' + correct + '\n```'
  for (const events of [[], [user(correct, 'tool')], [tutor(correct)], [user(correct), user('直接讲')],
    [user(code + '\n' + code)], [user('SELECT PRIVATE_FIELD FROM orders')], [user('【作答】\n' + code)]]) {
    const output = await run(events)
    assert.ok(parseView(output).unavailable)
    assert.equal(parseView(output).result, undefined)
    assert.doesNotMatch(output, /PRIVATE_FIELD|均符合目标/)
  }
})

test('lab results are teaching context, never a learner statement, a grade, or the answer to the previous question', async () => {
  const submission = '【SQL 练习】\n' + correct
  assert.equal(isRuleStatement(submission), false)
  assert.equal(isRuleStatement('【复查请求】请核对 retryOf=v-old'), false)
  const question = '上一道正式题'
  const content = await run([user(submission)])
  const events = [tutor(question), user('我的回答'), { type: 'tool/call', data: { name: 'sql_lab', callId: 'lab1' } },
    { type: 'tool/result', data: { message: { source: { callId: 'lab1' }, content } } }]
  assert.throws(() => answerEvidence(session(events), question), /作答证据/)
  assert.throws(() => answerEvidence(session([...events, user(submission)]), question), /不是正式作答证据/)
  assert.throws(() => answerEvidence(session([...events, user(correct)]), question), /正式题面不匹配/)
  assert.match(examinerHistory(session(events), events.length).priorQuestions[0].question, /不同顾客人数/)
  const byOrder = '【SQL 练习】\n任务：orders\n' + wrong
  const orderEvents = [tutor(question), user(byOrder), { type: 'tool/call', data: { name: 'sql_lab', callId: 'lab1' } },
    { type: 'tool/result', data: { message: { source: { callId: 'lab1' }, content: await run([user(byOrder)]) } } }]
  assert.equal(isRuleStatement(byOrder), false)
  assert.throws(() => answerEvidence(session(orderEvents), question), /作答证据/)
  assert.match(examinerHistory(session(orderEvents), orderEvents.length).priorQuestions.at(-1).question, /订单笔数.*游客/)
  const fresh = '会员进馆三次，礼物按会员发，毛巾按次发。分别准备多少？'
  const answer = answerEvidence(session([...events, tutor(fresh), user('一份礼物，三条毛巾。')]), fresh)
  assert.equal(answer.hintsUsed, 0)
  assert.equal(answer.repeated, false)
})
