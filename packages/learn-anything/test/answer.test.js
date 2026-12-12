import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatQuizAnswer, parseQuizAction, quizAnswerDisplay, quizHistory, HELP_PREFIX } from '../src/quiz/answer.js'
import { flashcardHistory } from '../src/quiz/flashcard.js'

test('opening a SQL exercise closes the pending card and scopes later requests to the lab', () => {
  for (const [view, history] of [['quiz', quizHistory], ['flashcard', flashcardHistory]]) {
    const views = [{ seq: 1, view: { view, id: 'previous' } }]
    const nodes = []
    const chat = { timeline: { turns: new Map([[1, { data: new Map([['learn-anything', { views }]]) }]]) }, legacy: { nodes } }
    assert.equal(history(chat, 'previous').closed, null)
    views.push({ seq: 2, view: { view: 'sql-lab' } })
    nodes.push({ kind: 'user', seq: 3, content: [{ type: 'text', text: '直接讲' }] })
    assert.equal(history(chat, 'previous').closed, 'superseded')
    views.push({ seq: 4, view: { view, id: 'next' } })
    assert.equal(history(chat, 'next').closed, null)
  }
})

test('learning help remains an open exercise and counts assistance separately from hint levels', () => {
  const help = `${HELP_PREFIX}这个词不懂：原题（互动题 q-help）`
  assert.deepEqual(parseQuizAction(help), { id: 'q-help', action: 'help' })
  const node = (text, seq) => ({ kind: 'user', seq, content: [{ type: 'text', text }] })
  const state = quizHistory({ legacy: { nodes: [
    node(help, 2), node('【求提示】原题（互动题 q-help，第 1 次提示）', 3),
    node(`${HELP_PREFIX}不知道从哪开始（互动题 q-help）`, 4),
    node(`${HELP_PREFIX}另一题（互动题 q-other）`, 5), node(`引用：${help}`, 6),
  ] } }, 'q-help')
  assert.deepEqual(state, { closed: null, answerText: null, hints: 1, helpRequests: 2, lastSeq: 4 })
})

test('a delivered reveal request ends only its own attempt, including after replay', () => {
  const reveal = `${HELP_PREFIX}直接讲：重试。请示范解法。（互动题 q-1）`
  assert.deepEqual(parseQuizAction(reveal), { id: 'q-1', action: 'reveal' })
  const nodes = [reveal, '【作答】更晚的答案（互动题 q-1）'].map((text, i) => ({ kind: 'user', seq: i + 2, content: [{ type: 'text', text }] }))
  const chat = { legacy: { nodes } }
  assert.deepEqual(quizHistory(chat, 'q-1'), { closed: 'reveal', answerText: null, hints: 0, helpRequests: 0, lastSeq: 2 })
  assert.equal(quizHistory(chat, 'q-2').closed, null)
})

test('typed requests are scoped to a currently open quiz and leave earlier submissions intact', () => {
  const views = [{ seq: 2, view: { view: 'quiz', id: 'q-typed' } }]
  const nodes = []
  const chat = { timeline: { turns: new Map([[1, { data: new Map([['learn-anything', { views }]]) }]]) }, legacy: { nodes } }
  const node = (text, seq) => ({ kind: 'steering', seq, content: [{ type: 'text', text }] })
  nodes.push(node('直接讲', 1), node('先别讲，给个方向', 3), node('【学习补给】直接讲（互动题 q-other）', 4))
  assert.equal(quizHistory(chat, 'q-typed').closed, null)
  nodes.push(node('请直接讲吧', 6))
  assert.equal(quizHistory(chat, 'q-typed').closed, 'reveal')
  nodes.splice(3, 0, node('【作答】我先试（互动题 q-typed）', 5))
  assert.equal(quizHistory(chat, 'q-typed').closed, 'answered')
  views.push({ seq: 7, view: { view: 'quiz', id: 'q-next' } })
  assert.equal(quizHistory(chat, 'q-next').closed, null)
})

test('retry identity reaches grading without cluttering the displayed answer', () => {
  const text = formatQuizAnswer({ id: 'q-retry', title: '换个场景再试', retryOf: 'v-original',
    answers: [{ prompt: '你的判断', value: '先判断核心线程数量\n再看队列容量' }], sources: ['m-book#1'], confidence: 'sure' })
  assert.ok(text.includes('重赛记录：v-original'))
  assert.equal(parseQuizAction(text).id, 'q-retry')
  const display = quizAnswerDisplay(text)
  assert.ok(display.includes('先判断核心线程数量\n再看队列容量'))
  assert.ok(display.includes('把握：稳'))
  assert.ok(!display.includes('v-original'))
  assert.ok(!display.includes('m-book#1'))
})

test('reissuing a formal question preserves help and reveals without closing a fresh practice copy', () => {
  const views = [
    { seq: 1, view: { view: 'quiz', id: 'q1', question: '加印吗？' } },
    { seq: 4, view: { view: 'quiz', id: 'q2', question: '加 印 吗？' } },
    { seq: 6, view: { view: 'quiz', id: 'q3', question: '加印吗？', purpose: 'practice' } },
    { seq: 7, view: { view: 'quiz', id: 'q4', question: '撤单吗？' } },
    { seq: 9, view: { view: 'quiz', id: 'q5', question: '加印吗？' } },
  ]
  const nodes = []
  const chat = { timeline: { turns: new Map([[1, { data: new Map([['learn-anything', { views }]]) }]]) }, legacy: { nodes } }
  const node = (text, seq) => ({ kind: 'user', seq, content: [{ type: 'text', text }] })
  nodes.push(node('给个方向', 2), node('【换题】太难了（互动题 q1）', 3), node('直接讲', 8))
  assert.equal(quizHistory(chat, 'q1').closed, 'easier')
  assert.equal(quizHistory(chat, 'q2').helpRequests, 1)
  assert.equal(quizHistory(chat, 'q5').closed, null)
  nodes.splice(2, 0, node('直接讲', 5))
  assert.equal(quizHistory(chat, 'q2').closed, 'reveal')
  assert.equal(quizHistory(chat, 'q3').closed, 'superseded')
  assert.equal(quizHistory(chat, 'q5').closed, 'reveal')
})

test('practice answers retain coaching intent through submission and history display', () => {
  const text = formatQuizAnswer({ id: 'q-practice', title: '对照观察', purpose: 'practice',
    answers: [{ prompt: '判断依据', value: '先看每路原片是否清晰' }] })
  assert.match(text, /^【作答】对照观察\n用途：理解练习（不计掌握度）\n/)
  assert.equal(parseQuizAction(text).id, 'q-practice')
  assert.equal(parseQuizAction(text).action, 'answered')
  assert.equal(quizAnswerDisplay(text), '· 判断依据 → 先看每路原片是否清晰\n提示：0 次')
})

test('a new flashcard closes the previous unanswered quiz', () => {
  const chat = { timeline: { turns: new Map([[1, { data: new Map([['learn-anything', { views: [
    { seq: 2, view: { view: 'quiz', id: 'q-old' } }, { seq: 5, view: { view: 'flashcard', id: 'f-new' } },
  ] }]]) }]]) } }
  assert.equal(quizHistory(chat, 'q-old').closed, 'superseded')
})
