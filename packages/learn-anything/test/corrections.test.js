import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evidence } from './helpers/assessment.js'
import { readTargetMap, exportTargetMarkdown } from '../src/host/target-edit.js'
import { parseView, targetMapView } from '../src/host/render.js'
import { formatQuizAnswer } from '../src/quiz/answer.js'
import * as store from '../src/host/store.js'

const point = () => ({
  id: 'point', title: '复查', kind: 'knowledge', phase: 'verify', models: [{
    id: 'm', type: 'discriminative', concept: '条件', phase: 'verify', reference: 'PRIVATE REFERENCE', targetMap: { examples: [] },
  }],
})
const wrong = (id, changes) => ({
  id, kpId: 'point', modelId: 'm', question: '题 ' + id, questionType: 'scenario', answer: '回答 ' + id,
  verdict: 'wrong', evidence: evidence(), feedback: 'PRIVATE FEEDBACK', attribution: 'careless', ...changes,
})
const retry = (original, id, changes) => ({
  ...original, id, retryOf: original.id, question: '题 ' + id, answer: '回答 ' + id, verdict: 'correct', novel: true,
  hintsUsed: 0, evidence: { ...evidence(), retryOf: original.id }, ...changes,
})
async function workspace(t, kp, records) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-correction-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const paths = store.paths(cwd)
  await store.withWorkspaceWrite(cwd, async () => {
    await store.writeJson(paths.kp(kp.id), kp)
    for (const record of records) await store.appendJsonl(paths.verifications, record)
  })
  return cwd
}

test('one open correction wins over recent closed or unconfirmed history and shows only the endpoints', async (t) => {
  const kp = point()
  const first = wrong('first')
  const middle = retry(first, 'mid', { verdict: 'partial' })
  const answer = formatQuizAnswer({ id: 'q1', title: 'CARD TITLE', answers: [{ prompt: '理由', value: '分开统计 <img>' }],
    confidence: 'sure', hints: 1, retryOf: middle.id, sources: ['PRIVATE SOURCE'] })
  const helped = retry(middle, 'latest', { hintsUsed: 1, answer })
  const closed = wrong('closed')
  const records = [first, middle, helped, closed, retry(closed, 'pass'), wrong('old', { evidence: undefined, answer: 'PRIVATE UNVERIFIED' })]
  const cwd = await workspace(t, kp, records)
  const { view } = await readTargetMap(cwd, kp.id)
  assert.deepEqual(view.models[0].retrySummary, {
    retryOf: 'first', question: '题 first', answer: '回答 first', status: 'assisted',
    latest: { question: '题 latest', answer: '· 理由 → 分开统计 <img>' },
  })
  const { markdown } = await exportTargetMarkdown(cwd, kp.id)
  assert.match(markdown, /辅助后做对 · 题 first[\s\S]+最近的回答 · 理由 → 分开统计/)
  assert.doesNotMatch(markdown, /题 mid|<img>/)
  assert.doesNotMatch(JSON.stringify(view) + markdown, /PRIVATE|CARD TITLE|重赛记录：|把握：|提示：|careless/)
  assert.deepEqual(await store.readJsonl(store.paths(cwd).verifications), JSON.parse(JSON.stringify(records)))
})

test('the information-point summary uses the same fact and never invents an unverified submission', async (t) => {
  const kp = { id: 'point', title: '事实', kind: 'information', facts: [
    { id: 'a', prompt: '甲的提问', answer: 'PRIVATE A' }, { id: 'b', prompt: '乙的提问', answer: 'PRIVATE B' },
  ] }
  const first = wrong('first', { modelId: null, factId: 'a', questionType: 'recall', answer: 'PRIVATE OLD', evidence: undefined })
  const pass = retry(first, 'recall', { modelId: undefined })
  const mismatch = retry(first, 'OTHER', { factId: 'b' })
  const cwd = await workspace(t, kp, [first, pass, mismatch])
  const { view } = await readTargetMap(cwd, kp.id)
  assert.deepEqual(view.retrySummary, {
    question: '题 first', answer: '', status: 'independent', latest: { question: '题 recall', answer: '回答 recall' },
  })
  const { markdown } = await exportTargetMarkdown(cwd, kp.id)
  assert.match(markdown, /已独立通过一次 · 题 first[\s\S]+最近的回答 · 回答 recall/)
  assert.doesNotMatch(JSON.stringify(view) + markdown, /PRIVATE|OTHER|当时的回答/)
  const unconfirmed = parseView(targetMapView(kp, [first, { ...pass, evidence: undefined, answer: 'PRIVATE RETRY' }]))
  assert.deepEqual(unconfirmed.retrySummary, { question: '题 first', answer: '', status: 'unconfirmed' })
})

test('verification examples retain learner work and sources without disclosing any examiner key', async (t) => {
  const kp = point()
  const records = [wrong('wrong'), wrong('good', { verdict: 'correct', sources: ['source#1'] }), wrong('old', { verdict: 'correct', evidence: undefined })]
  kp.models[0].targetMap.examples = records.map((v) => ({
    id: 'ex-' + v.id, tag: 'v', origin: 'verification', verificationId: v.id,
    checked: true, input: v.question, output: 'PRIVATE KEY', polarity: 'pos',
  }))
  const cwd = await workspace(t, kp, records)
  const raw = targetMapView(kp, records)
  const { markdown } = await exportTargetMarkdown(cwd, kp.id)
  const examples = parseView(raw).models[0].examples
  assert.equal(examples.length, 1)
  assert.equal(examples[0].output, '回答 good')
  assert.deepEqual(examples[0].sources, ['source#1'])
  assert.match(markdown, /回答 good/)
  assert.doesNotMatch(raw + markdown, /PRIVATE|回答 old/)
  assert.deepEqual(await store.requireKp(cwd, kp.id), kp)
})

test('review projections stay bounded without changing long history or truncating surrogate pairs', async (t) => {
  const kp = point()
  const records = Array.from({ length: 11 }, (_, i) => wrong(String(i), { question: 'Q'.repeat(598) + '😄tail', answer: 'A'.repeat(2000) }))
  const cwd = await workspace(t, kp, records)
  const { view } = await readTargetMap(cwd, kp.id)
  const summary = view.models[0].retrySummary
  assert.equal(summary.question, 'Q'.repeat(598) + '…')
  assert.equal(summary.answer, 'A'.repeat(599) + '…')
  const { markdown } = await exportTargetMarkdown(cwd, kp.id)
  assert.equal(markdown.match(/待复查 · /gu).length, 5)
  assert.equal((await store.readJsonl(store.paths(cwd).verifications)).at(-1).answer.length, 2000)
})
