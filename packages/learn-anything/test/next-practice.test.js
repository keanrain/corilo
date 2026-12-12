import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as store from '../src/host/store.js'
import { retryChains, listMistakes } from '../src/host/retry.js'
import { nextPractice, practiceAdvice } from '../src/host/next-practice.js'
import { mistakesGet, reviewDue } from '../src/host/tools/review.js'
import { evidence } from './helpers/assessment.js'

const models = ['ordinary', 'transfer', 'assisted', 'repeated', 'sure'].map((id) => ({
  id, type: 'discriminative', concept: id, phase: 'verify', targetMap: { examples: [] },
}))
const kps = [
  { id: 'kp', title: '技能', kind: 'knowledge', models },
  { id: 'facts', title: '信息', kind: 'information', models: [], facts: [{ id: 'a' }, { id: 'b' }] },
  { id: 'skip', title: '已跳过', kind: 'knowledge', models, skipped: true },
]
const course = { chapters: [{ kpIds: kps.map((kp) => kp.id) }] }
const wrong = (id, fields = {}) => ({
  id, kpId: 'kp', modelId: id, questionType: 'scenario', verdict: 'wrong', question: '题目 ' + id,
  answer: '我的回答 ' + id, feedback: 'PRIVATE-FEEDBACK', correction: { rule: 'PRIVATE-RULE' },
  attribution: 'careless', evidence: evidence(), ...fields,
})
const retry = (original, id, fields = {}) => ({
  ...original, id, retryOf: original.id, evidence: { ...evidence(), retryOf: original.id },
  verdict: 'correct', hintsUsed: 0, novel: true, ...fields,
})
const chains = (records) => retryChains(records, course, kps)
const due = models.map(({ id }) => ({ kpId: 'kp', modelId: id }))
const transfer = wrong('transfer', { questionType: 'transfer', verdict: 'partial' })
const helped = wrong('assisted')
const assisted = retry(helped, 'helped', { hintsUsed: 1 })
const sure = wrong('sure', { confidence: 'sure' })

test('each advice cites a verified observation and offers one step, without diagnostic claims', () => {
  const advice = (...records) => practiceAdvice(chains(records)[0])
  assert.equal(practiceAdvice(null), '')
  assert.equal(advice({ ...sure, evidence: undefined }), '')
  assert.equal(advice(sure, retry(sure, 'pass')), '')
  assert.match(advice(sure), /选「稳」.*答错.*条件/)
  assert.match(advice(transfer), /迁移题.*独立选择方法/)
  assert.match(advice(helped, assisted), /借助提示答对.*独立/)
  assert.match(advice(helped, retry(helped, 'guess', { confidence: 'guess' })), /猜测.*独立/)
  assert.match(advice(wrong('ordinary', { attribution: 'missing-prereq' })), /前一步/)
  assert.doesNotMatch(advice(sure), /PRIVATE|粗心|误解|心理|careless/)
})

test('warm-ups rank verified unresolved chains only, preserving due order for ties', () => {
  const root = wrong('repeated')
  const records = [transfer, root, retry(root, 'again', { verdict: 'wrong' }), helped, assisted, sure]
  const select = (items) => nextPractice(chains(records), items)
  assert.equal(select(due).chain.original.id, sure.id)
  assert.equal(select(due.slice(0, 4)).chain.original.id, helped.id)
  assert.match(select([due[3], due[2]]).advice, /多次答错.*示范/)
  assert.equal(select(due.slice(0, 2)).chain.original.id, transfer.id)
  assert.equal(select(due.slice(0, 1)).item, due[0])
  assert.equal(select([]), null)
  records.push(retry(sure, 'closed'))
  assert.equal(select(due).chain.original.id, helped.id)
  assert.equal(select([due[4]]).chain, undefined)
})

test('multiple open mistakes refer to the same model or fact before counting as repeated', () => {
  const fact = (id, factId) => wrong(id, { kpId: 'facts', modelId: undefined, factId, questionType: 'recall' })
  const cards = [due[1], { kpId: 'facts' }]
  const records = [transfer, fact('x', 'a'), fact('y', 'b'), { ...fact('old', 'a'), evidence: undefined }]
  assert.equal(nextPractice(chains(records), cards).chain.original.id, transfer.id)
  records.push({ ...records[1], id: 'duplicate' })
  assert.equal(nextPractice(chains(records), cards).chain.original.id, transfer.id)
  records.push(fact('z', 'a'))
  const pick = nextPractice(chains(records), cards)
  assert.equal(pick.chain.original.id, 'z')
  assert.match(pick.advice, /多次答错.*独立回忆/)
})

async function fixture(t, records) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-next-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const paths = store.paths(cwd)
  const cards = Object.fromEntries([...due, { kpId: 'skip', modelId: 'sure' }].map((item, i) =>
    [item.kpId + '/' + item.modelId, { ...item, card: { due: '2026-09-0' + (i + 1) + 'T00:00:00Z' } }]))
  await store.withWorkspaceWrite(cwd, async () => {
    await store.writeJson(paths.course, course)
    for (const kp of kps) await store.writeJson(paths.kp(kp.id), kp)
    await store.writeJson(paths.reviews, { version: 1, cards })
    for (const record of records) await store.appendJsonl(paths.verifications, record)
  })
  return { env: { cwd, now: () => new Date('2026-09-04T00:00:00Z') }, paths }
}

test('the tool chooses one due target, ignores removed and skipped items, and leaves scheduling and history untouched', async (t) => {
  const records = [sure, wrong('ignored', { kpId: 'skip', modelId: 'sure', confidence: 'sure' }),
    wrong('removed', { confidence: 'sure' }), transfer, helped, assisted, wrong('ordinary', { evidence: undefined, confidence: 'sure' })]
  const { env, paths } = await fixture(t, records)
  const before = await store.readJson(paths.reviews)
  const history = await store.readJsonl(paths.verifications)
  const all = await reviewDue.execute({}, env)
  assert.match(all, /到期复习 4 项[\s\S]*ordinary[\s\S]*transfer[\s\S]*assisted[\s\S]*repeated/)
  const warm = await reviewDue.execute({ warmup: true, limit: 1 }, env)
  assert.match(warm, /到期复习 1 项[\s\S]*借助提示答对[\s\S]*retryOf=assisted，目标 kpId=kp、modelId=assisted/)
  assert.doesNotMatch(warm, /PRIVATE|我的回答|transfer|ordinary|ignored|removed|sure/)
  assert.match(await reviewDue.execute({ warmup: true }, { ...env, now: () => new Date('2026-09-20') }), /retryOf=sure/)
  assert.deepEqual(await store.readJson(paths.reviews), before)
  assert.deepEqual(await store.readJsonl(paths.verifications), history)
  assert.equal(await reviewDue.execute({}, env), all)
})

test('explicit retry scope cannot change, and the tutor never receives private notes or an unverifiable answer', async (t) => {
  const legacy = wrong('ordinary', { evidence: undefined })
  const { env } = await fixture(t, [sure, helped, assisted, legacy])
  const lookup = (retryOf) => mistakesGet.execute({ retryOf }, env)
  const text = await lookup(helped.id)
  assert.match(text, /我的回答 assisted.*[\s\S]*建议复查 assisted.*借助提示答对/)
  assert.doesNotMatch(text, /PRIVATE|sure|careless|ordinary|examinerDigest/)
  const old = await lookup(legacy.id)
  assert.match(old, /题目 ordinary/)
  assert.doesNotMatch(old, /建议复查|我的回答|PRIVATE/)
  assert.equal((await listMistakes(env.cwd, { retryOf: helped.id }))[0].feedback, helped.feedback)
})
