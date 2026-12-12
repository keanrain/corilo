import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as store from '../src/host/store.js'
import { loadRetry, listMistakes, retryChains } from '../src/host/retry.js'
import { verificationRecord, mistakesGet, reviewDue, ALL_TOOLS } from '../src/host/tools.js'
import { exportTargetMarkdown } from '../src/host/target-edit.js'
import { parseView } from '../src/host/render.js'
import { modelMastery } from '../src/host/mastery.js'
import { assessAnswer } from '../src/host/assessment.js'
import { quizShowTool } from '../src/host/quiz.js'
import { formatQuizAnswer } from '../src/quiz/answer.js'
import { assessVerification, evidence } from './helpers/assessment.js'

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-retry-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const p = store.paths(cwd)
  await store.writeJson(p.course, { chapters: [{ kpIds: ['queue', 'facts'] }] })
  await store.writeJson(p.kp('queue'), { id: 'queue', title: '队列', kind: 'knowledge', phase: 'assess', models: [{ id: 'order', type: 'associative', input: '任务', output: '顺序', reference: '先进先出', phase: 'verify', targetMap: { examples: [] } }] })
  await store.writeJson(p.kp('facts'), { id: 'facts', title: '事实', kind: 'information', phase: 'memorize', facts: [{ prompt: '问', answer: '答' }], models: [] })
  const original = { id: 'v-old', kpId: 'queue', modelId: 'order', question: '原来的问题', answer: '错误答案', questionType: 'predict', verdict: 'wrong', sources: [], at: '2026-10-01T00:00:00Z' }
  await store.appendJsonl(p.verifications, original)
  return { cwd, p, original, env: { cwd, assessVerification, now: () => new Date('2026-10-02T00:00:00Z') } }
}

test('loadRetry requires a live mistake and the exact current target', async (t) => {
  const { cwd, p, original } = await fixture(t)
  assert.deepEqual(await loadRetry(cwd, original.id, { kpId: 'queue', modelId: 'order' }), original)
  for (const target of [{ kpId: 'queue', modelId: 'other' }, { kpId: 'facts', factId: 'fact-1' }, { kpId: 'queue', modelId: 'order', factId: 'x' }]) {
    await assert.rejects(loadRetry(cwd, original.id, target), /same kpId/)
  }
  await assert.rejects(loadRetry(cwd, 'missing'), /active wrong or partial/)
  await store.appendJsonl(p.verifications, { ...original, id: 'v-correct', verdict: 'correct' })
  await assert.rejects(loadRetry(cwd, 'v-correct'), /active wrong or partial/)
  await store.writeJson(p.course, { chapters: [{ kpIds: ['facts'] }] })
  await assert.rejects(loadRetry(cwd, original.id), /active wrong or partial/)
  assert.deepEqual(await listMistakes(cwd), [])
})

test('removed models and facts cannot be retried; legacy single fact remains usable', async (t) => {
  const { cwd, p, original } = await fixture(t)
  await store.appendJsonl(p.verifications, { ...original, id: 'v-fact', kpId: 'facts', modelId: undefined })
  assert.equal((await loadRetry(cwd, 'v-fact', { kpId: 'facts', factId: 'fact-1' })).factId, 'fact-1')
  const kp = await store.readJson(p.kp('facts'))
  kp.facts = [{ id: 'new', prompt: '新问', answer: '新答' }]
  await store.writeJson(p.kp('facts'), kp)
  await assert.rejects(loadRetry(cwd, 'v-fact'), /active wrong or partial/)
  const queue = await store.readJson(p.kp('queue'))
  queue.models = []
  await store.writeJson(p.kp('queue'), queue)
  await assert.rejects(loadRetry(cwd, original.id), /active wrong or partial/)
})

test('retry records use normal grading, compare answers and retain original history', async (t) => {
  const { cwd, p, original, env } = await fixture(t)
  const args = { kpId: 'queue', modelId: 'order', retryOf: original.id, question: '新情境下的任务顺序？', questionType: 'predict', answer: '正确顺序', verdict: 'correct', explainedRule: true }
  await assert.rejects(verificationRecord.execute({ ...args, question: '  原来的问题 \n' }, env), /new situation/)
  assert.equal((await store.readJsonl(p.verifications)).length, 1)
  const partial = parseView(await verificationRecord.execute({ ...args, question: '任务插队后呢？', verdict: 'partial' }, env))
  assert.equal(partial.retry.answer, original.answer)
  assert.equal(partial.retry.status, 'pending')
  const assisted = parseView(await verificationRecord.execute({ ...args, question: '有多个队列呢？', hintsUsed: 1 }, env))
  assert.equal(assisted.retry.status, 'assisted')
  assert.deepEqual(await listMistakes(cwd), [original])
  const view = parseView(await verificationRecord.execute(args, env))
  assert.deepEqual(view.retry, { id: original.id, question: original.question, answer: original.answer, currentQuestion: args.question, currentAnswer: args.answer, status: 'independent' })
  const records = await store.readJsonl(p.verifications)
  assert.deepEqual(records[0], original)
  assert.equal(records.at(-1).retryOf, original.id)
  const kp = await store.readJson(p.kp('queue'))
  assert.equal(view.level.to, modelMastery(kp.models[0], records.map(({ retryOf, ...record }) => record)), 'retry uses ordinary mastery rules')
  assert.deepEqual(await listMistakes(cwd), [])
})

test('card retry across sessions: a hint keeps it open, disclosure blocks grading, independent success closes it', async (t) => {
  const { cwd, p, original, env } = await fixture(t)
  const retryOf = original.id
  const ui = 'root = Quiz("队列", "predict", [Reason("为什么？")])'
  const user = (content) => ({ type: 'user/message', data: { source: { kind: 'user' }, content } })
  const grade = async () => JSON.stringify({ verdict: 'correct', questionType: 'predict', difficulty: 2, novel: true, explainedRule: true, feedback: '模拟判定', output: '先进先出' })
  async function attempt(question, help) {
    const args = { ui, question, retryOf }
    const content = await quizShowTool.execute(args, { agent: { session: { header: { cwd } } } })
    const { id } = parseView(content)
    const answer = formatQuizAnswer({ id, title: '队列', answers: [{ prompt: '为什么？', value: '先来的任务先处理。' }], retryOf })
    const events = [
      { type: 'tool/call', data: { name: 'quiz_show', callId: id, arguments: JSON.stringify(args) } },
      { type: 'tool/result', data: { message: { source: { kind: 'tool', callId: id }, content } } },
      ...(help ? [user(help)] : []), user(answer),
    ]
    const session = { id, seq: events.length, eventAt: (i) => events[i] }
    return verificationRecord.execute({ kpId: original.kpId, modelId: original.modelId, question, questionType: 'predict', retryOf },
      { ...env, assessVerification: (request, context) => assessAnswer(session, request, context, grade) })
  }
  assert.equal(parseView(await attempt('打印机先收到甲再收到乙，哪个先打印？', '给个方向')).retry.status, 'assisted')
  assert.deepEqual(await listMistakes(cwd), [original])
  await assert.rejects(attempt('排在甲后面的乙会先打到饭吗？', '直接讲'), /原题只作练习/)
  assert.equal((await store.readJsonl(p.verifications)).length, 2)
  assert.equal(parseView(await attempt('甲乙丙依次进队，两次出队后还剩谁？')).retry.status, 'independent')
  assert.deepEqual(await listMistakes(cwd), [])
  assert.deepEqual((await store.readJsonl(p.verifications)).slice(1).map((row) => row.evidence.retryOf), [retryOf, retryOf])
})

function retry(previous, extra = {}) {
  return { ...previous, id: previous.id + '-next', retryOf: previous.id, question: previous.question + ' 的变体',
    evidence: evidence(), hintsUsed: 0, novel: true, verdict: 'correct', ...extra }
}

test('assisted, guessed, repeated and insufficiently evidenced successes keep the original retryable', async (t) => {
  const { cwd, p, original } = await fixture(t)
  const kps = await store.listKps(cwd)
  for (const [index, [fields, status]] of [
    [{ hintsUsed: 1 }, 'assisted'], [{ confidence: 'guess' }, 'pending'], [{ novel: false }, 'pending'],
    [{ evidence: undefined }, 'unconfirmed'], [{ evidence: { ...evidence(), examinerDigest: 'bad' } }, 'unconfirmed'],
    [{ novel: undefined }, 'unconfirmed'], [{ hintsUsed: undefined }, 'unconfirmed'], [{ questionType: 'recall' }, 'unconfirmed'],
  ].entries()) {
    const attempt = retry(original, { id: 'attempt-' + index, ...fields })
    await store.appendJsonl(p.verifications, attempt)
    assert.deepEqual(await listMistakes(cwd), [original])
    assert.equal(retryChains([original, attempt], null, kps)[0].status, status)
  }
  const clean = retry(original, { evidence: { ...evidence(), retryOf: original.id } })
  await store.appendJsonl(p.verifications, clean)
  assert.deepEqual(await listMistakes(cwd), [])
  assert.equal(retryChains(await store.readJsonl(p.verifications), null, kps)[0].status, 'independent')
})

test('links to a root or earlier mistake share one chain; a later relapse starts a new chain', async (t) => {
  const { cwd, p, original } = await fixture(t)
  const partial = retry(original, { verdict: 'partial' })
  const wrong = retry(partial, { verdict: 'wrong', confidence: 'sure' })
  const helped = retry(original, { id: 'helped', hintsUsed: 1 })
  const other = { ...original, id: 'other' }
  for (const entry of [partial, other, wrong, helped]) await store.appendJsonl(p.verifications, entry)
  assert.deepEqual(await listMistakes(cwd), [original, other])
  const pass = retry(wrong)
  await store.appendJsonl(p.verifications, pass)
  assert.deepEqual(await listMistakes(cwd), [other])
  const relapse = retry(partial, { id: 'relapse', verdict: 'wrong' })
  await store.appendJsonl(p.verifications, relapse)
  assert.deepEqual(await listMistakes(cwd), [relapse, other])
  const records = await store.readJsonl(p.verifications)
  const chains = retryChains(records, await store.readJson(p.course), await store.listKps(cwd))
  assert.deepEqual(chains.map((chain) => [chain.original.id, chain.latest.id, chain.status]), [
    [relapse.id, relapse.id, 'pending'], [original.id, pass.id, 'independent'], [other.id, other.id, 'unconfirmed'],
  ])
  assert.deepEqual(records, [original, partial, other, wrong, helped, pass, relapse])
})

test('only active, matching targets and source IDs can close a chain, including legacy single-card recalls', async (t) => {
  const { cwd, p, original } = await fixture(t)
  const queue = await store.readJson(p.kp('queue'))
  queue.models.push({ id: 'other' })
  await store.writeJson(p.kp('queue'), queue)
  const fact = { ...original, id: 'v-fact', kpId: 'facts', modelId: undefined, questionType: 'recall' }
  await store.appendJsonl(p.verifications, fact)
  for (const [index, fields] of [
    { modelId: 'other' }, { modelId: undefined, kpId: 'facts', factId: 'fact-1', questionType: 'recall' },
    { retryOf: 'missing' }, { evidence: { ...evidence(), retryOf: 'unrelated' } }, { retryOf: undefined },
  ].entries()) await store.appendJsonl(p.verifications, retry(original, { id: 'other-' + index, ...fields }))
  const recall = retry(fact, { factId: 'fact-1', novel: false })
  await store.appendJsonl(p.verifications, { ...recall, evidence: evidence(), id: 'not-recall', questionType: 'predict' })
  await store.appendJsonl(p.verifications, { ...recall, evidence: evidence(), id: 'helped', hintsUsed: 1 })
  assert.deepEqual((await listMistakes(cwd)).map((item) => item.id), [fact.id, original.id])
  await store.appendJsonl(p.verifications, recall)
  assert.deepEqual(await listMistakes(cwd), [original])
  await store.writeJson(p.kp('queue'), { ...queue, skipped: true })
  assert.deepEqual(await listMistakes(cwd), [])
  await assert.rejects(loadRetry(cwd, original.id), /active wrong or partial/)
})

test('mistakes_get lists newest first with bounds and kp filters', async (t) => {
  const { cwd, p, original, env } = await fixture(t)
  for (let i = 0; i < 35; i++) await store.appendJsonl(p.verifications, { ...original, id: `v-${i}`, at: `2026-10-02T00:00:${String(i).padStart(2, '0')}Z` })
  await store.appendJsonl(p.verifications, { ...original, id: 'v-fact', kpId: 'facts', modelId: undefined, verdict: 'partial' })
  assert.equal((await listMistakes(cwd, { limit: 100 })).length, 30)
  assert.equal((await listMistakes(cwd, { limit: 1 }))[0].id, 'v-34')
  assert.equal((await listMistakes(cwd, { kpId: 'facts' })).length, 1)
  assert.match(await mistakesGet.execute({ kpId: 'facts' }, env), /v-fact/)
  assert.match(await mistakesGet.execute({ kpId: 'missing' }, env), /没有可重赛/)
  assert.equal(ALL_TOOLS.find((tool) => tool.name === 'mistakes_get').readOnly, true)
})

test('warm-up selects just one due high-confidence mistake without rescheduling or reordering review_due', async (t) => {
  const { p, original, env } = await fixture(t)
  const reviews = { version: 1, cards: {
    facts: { kpId: 'facts', card: { due: '2026-09-01T00:00:00Z' } },
    'queue/order': { kpId: 'queue', modelId: 'order', card: { due: '2026-10-01T00:00:00Z' } },
  } }
  await store.writeJson(p.reviews, reviews)
  const wrong = retry(original, { verdict: 'wrong', confidence: 'sure' })
  await store.appendJsonl(p.verifications, wrong)
  await store.appendJsonl(p.verifications, retry(wrong, { hintsUsed: 1 }))
  const all = await reviewDue.execute({}, env)
  assert.match(all, /到期复习 2 项[\s\S]*事实[\s\S]*队列/)
  const one = await reviewDue.execute({ warmup: true, limit: 1 }, env)
  assert.match(one, /到期复习 1 项[\s\S]*队列[\s\S]*retryOf=v-old，目标 kpId=queue、modelId=order/)
  assert.doesNotMatch(one, /事实|错误答案/)
  const earlier = { ...env, now: () => new Date('2026-09-30T00:00:00Z') }
  assert.doesNotMatch(await reviewDue.execute({ warmup: true }, earlier), /队列|retryOf/)
  await store.appendJsonl(p.verifications, retry(original, { id: 'passed' }))
  const fallback = await reviewDue.execute({ warmup: true }, env)
  assert.match(fallback, /事实/)
  assert.doesNotMatch(fallback, /队列|retryOf/)
  assert.equal(await reviewDue.execute({}, env), all)
  assert.deepEqual(await store.readJson(p.reviews), reviews)
})

test('warm-up can target an overdue fact by ID without disclosing the answer', async (t) => {
  const { p, env, original } = await fixture(t)
  const fact = { ...original, id: 'f', kpId: 'facts', modelId: undefined, questionType: 'recall', confidence: 'sure', evidence: evidence() }
  await store.appendJsonl(p.verifications, fact)
  assert.equal(await reviewDue.execute({ warmup: true }, env), '今天没有到期的复习。')
  await store.writeJson(p.reviews, { version: 1, cards: {
    facts: { kpId: 'facts', card: { due: '2026-10-01T00:00:00Z' } },
    'queue/order': { kpId: 'queue', modelId: 'order', card: { due: '2026-09-01T00:00:00Z' } },
  } })
  const text = await reviewDue.execute({ warmup: true }, env)
  assert.match(text, /独立回忆[\s\S]*retryOf=f，目标 kpId=facts、factId=fact-1/)
  assert.doesNotMatch(text, /队列|错误答案/)
})

test('fact exports give the recall prompt and verified attempt without revealing the key', async (t) => {
  const { cwd, p } = await fixture(t)
  const kp = await store.requireKp(cwd, 'facts')
  kp.facts = [{ id: 'cap', prompt: '国家的首都？', answer: 'PRIVATE-RECALL-KEY' }]
  await store.writeJson(p.kp('facts'), kp)
  await store.appendJsonl(p.verifications, {
    id: 'rc', kpId: kp.id, factId: 'cap', question: '国家的首都？', answer: '我的尝试',
    questionType: 'recall', verdict: 'wrong', feedback: 'PRIVATE-FEEDBACK', evidence: evidence(),
  })
  const { markdown } = await exportTargetMarkdown(cwd, kp.id)
  assert.match(markdown, /待复查 · 国家的首都？/)
  assert.match(markdown, /当时的回答 · 我的尝试/)
  assert.doesNotMatch(markdown, /PRIVATE-|原来的问题/)
})

test('a selected mistake stays scoped and a stale retry cannot resurrect a completed chain', async (t) => {
  const { cwd, env, p, original } = await fixture(t)
  await store.appendJsonl(p.verifications, { ...original, id: 'v-other', question: '无关问题' })
  const lookup = () => mistakesGet.execute({ retryOf: original.id }, env)
  assert.match(await lookup(), /v-old/)
  assert.doesNotMatch(await lookup(), /v-other/)
  const failed = retry(original, { verdict: 'wrong' })
  await store.appendJsonl(p.verifications, failed)
  await store.appendJsonl(p.verifications, retry(failed, { hintsUsed: 0 }))
  assert.match(await lookup(), /已通过复查/)
  assert.doesNotMatch(await lookup(), /无关问题/)
  await assert.rejects(loadRetry(cwd, original.id), /already passed/)
  await assert.rejects(loadRetry(cwd, failed.id), /already passed/)
  assert.equal((await loadRetry(cwd, 'v-other')).id, 'v-other')
})
