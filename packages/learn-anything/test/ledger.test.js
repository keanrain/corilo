import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evidence } from './helpers/assessment.js'
import { outlineView, parseView, targetMapView } from '../src/host/render.js'
import { readTargetMap, exportTargetMarkdown } from '../src/host/target-edit.js'
import * as store from '../src/host/store.js'

const point = () => ({
  id: 'paid', title: '日报', kind: 'knowledge', phase: 'verify',
  models: ['people', 'orders'].map((id) => ({
    id, type: 'discriminative', concept: id === 'people' ? '付费人数' : '订单数', phase: 'verify',
    targetMap: { examples: [] }, reference: 'PRIVATE REFERENCE',
  })),
})
const miss = (id, fields) => ({
  id, kpId: 'paid', modelId: 'people', questionType: 'scenario', verdict: 'wrong',
  question: '问题 ' + id, answer: '回答 ' + id, feedback: 'PRIVATE FEEDBACK', evidence: evidence(), ...fields,
})
const retry = (id, retryOf, fields) => miss(id, {
  retryOf, evidence: { ...evidence(), retryOf }, verdict: 'correct', novel: true, hintsUsed: 0, ...fields,
})
const correction = { rule: '人数按用户去重。', counterexample: '小夏再付一单，人数不变。' }

async function readBoth(t, kp, records) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-ledger-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const p = store.paths(cwd)
  await store.withWorkspaceWrite(cwd, async () => {
    await store.writeJson(p.kp(kp.id), kp)
    await store.appendJsonl(p.diagnoses, { id: 'diag', kpId: kp.id, prescription: ['PRIVATE DIAGNOSIS'] })
    for (const row of records) await store.appendJsonl(p.verifications, row)
  })
  const before = await store.readJsonl(p.verifications)
  const { view } = await readTargetMap(cwd, kp.id)
  const { markdown } = await exportTargetMarkdown(cwd, kp.id)
  assert.deepEqual(await store.readJsonl(p.verifications), before)
  assert.equal(await store.readJson(p.reviews, null), null)
  assert.doesNotMatch(JSON.stringify(view) + markdown, /PRIVATE/)
  return { view, markdown }
}

test('a single point-wide ledger joins the original correction to the latest retry and preserves v0.3 summaries', async (t) => {
  const { view, markdown } = await readBoth(t, point(), [
    miss('first', { correction: { ...correction, feedback: 'PRIVATE FIELD' } }),
    retry('later', 'first', { verdict: 'wrong', confidence: 'sure' }),
    retry('helped', 'later', { hintsUsed: 1 }),
    miss('partial', { modelId: 'orders', verdict: 'partial', confidence: 'sure', correction: {
      rule: '每张订单计一次。', counterexample: '一人付款两次可能对应两单。',
    } }),
    retry('passed', 'partial', { modelId: 'orders' }),
    miss('recent'), miss('outside', { kpId: 'other' }), miss('removed', { modelId: 'missing' }),
  ])
  const { ledger, models } = view
  assert.deepEqual(ledger.map((item) => [item.modelId, item.status, item.highConfidence]), [
    ['people', 'assisted', true], ['people', 'pending', false], ['orders', 'independent', false],
  ])
  assert.deepEqual(ledger[0], {
    kind: 'knowledge', modelId: 'people', highConfidence: true, status: 'assisted', retryOf: 'first',
    question: '问题 first', answer: '回答 first', latest: { question: '问题 helped', answer: '回答 helped' }, correction,
  })
  assert.ok(models[0].retrySummary)
  assert.equal(models[0].retrySummary.correction, undefined)
  assert.equal(ledger[1].correction, undefined)
  assert.equal(ledger[2].retryOf, undefined)
  assert.equal(ledger[2].correction.rule, '每张订单计一次。')
  assert.match(markdown, /误区账本[\s\S]+曾选「稳」却答错[\s\S]+规律 · 人数按用户去重。[\s\S]+反例 · 小夏再付一单，人数不变。/)
  assert.equal(markdown.match(/问题 first/gu).length, 1)
  assert.doesNotMatch(markdown, /回答 later|outside|removed/)
})

test('missing or malformed public corrections never fall back to other fields or a different attempt', async (t) => {
  const kp = point()
  kp.models[0].targetMap.examples.push({ id: 'v1', tag: 'v', verificationId: 'key', output: 'PRIVATE KEY', checked: true })
  const { view, markdown } = await readBoth(t, kp, [
    miss('no-pair'), retry('retry', 'no-pair', { verdict: 'partial', correction }),
    miss('feedback', { correction: { ...correction, rule: 'PRIVATE FEEDBACK' } }),
    miss('reference', { correction: { ...correction, counterexample: 'PRIVATE REFERENCE' } }),
    miss('key', { correction: { ...correction, rule: 'PRIVATE KEY' } }),
    miss('broken', { correction: { rule: '只有一半' } }),
    miss('old', { evidence: undefined, answer: 'PRIVATE LEGACY', correction, confidence: 'sure' }),
  ])
  assert.equal(view.ledger.length, 5)
  assert.ok(view.ledger.every((item) => !item.correction && !item.highConfidence))
  assert.doesNotMatch(markdown, /规律 ·|反例 ·|只有一半|人数按用户/)
})

test('fact entries retain their own IDs and allow a safe contrast after independent recall', async (t) => {
  const kp = { id: 'paid', title: '计量单位', kind: 'information', facts: [
    { id: 'f', prompt: '问一', answer: 'PRIVATE FACT' }, { id: 'g', prompt: '问二', answer: 'PRIVATE OTHER' },
  ] }
  const fact = { modelId: undefined, factId: 'f', questionType: 'recall' }
  const { view, markdown } = await readBoth(t, kp, [
    miss('one', { ...fact, correction }), retry('two', 'one', fact),
    miss('three', { ...fact, factId: 'g', correction: { ...correction, rule: 'PRIVATE OTHER' } }),
  ])
  assert.deepEqual(view.ledger.map((entry) => entry.factId), ['g', 'f'])
  assert.equal(view.ledger[1].kind, 'information')
  assert.equal(view.ledger[1].modelId, undefined)
  assert.deepEqual(view.ledger[1].correction, correction)
  assert.equal(view.retrySummary.retryOf, 'three')
  assert.match(markdown, /已独立通过一次 · 问题 one[\s\S]+记忆卡[\s\S]+最近的回答 · 回答 two/)
})

test('unverified history keeps the old summary only and the ledger stays bounded across models', () => {
  const kp = point()
  const legacy = parseView(targetMapView(kp, [miss('old', { evidence: undefined, correction, answer: 'PRIVATE LEGACY' })]))
  assert.equal(legacy.ledger, undefined)
  assert.deepEqual(legacy.models[0].retrySummary, { question: '问题 old', answer: '', status: 'unconfirmed' })
  const many = Array.from({ length: 10 }, (_, i) => miss(String(i), { modelId: i % 2 ? 'people' : 'orders' }))
  const { ledger } = parseView(targetMapView(kp, [miss('earlier', { confidence: 'sure' }), ...many]))
  assert.deepEqual(ledger.map((item) => item.retryOf), ['earlier', '9', '8', '7', '6'])
})

test('outline renders the optional capstone contract together in the card and text without granting credit', () => {
  const base = { goal: '完成日报', status: 'active', chapters: [] }
  const task = { capstoneTask: '独立核对日报', acceptanceCriteria: ['逐项核对', '解释差异'] }
  const rendered = outlineView({ ...base, ...task }, [])
  const view = parseView(rendered)
  assert.equal(view.capstoneTask, task.capstoneTask)
  assert.deepEqual(view.acceptanceCriteria, task.acceptanceCriteria)
  assert.match(rendered.split('<!--')[0], /终局任务 · 独立核对日报[\s\S]+验收标准[\s\S]+逐项核对[\s\S]+解释差异/)
  assert.doesNotMatch(rendered, /通过|已达标/)
  for (const invalid of [{ capstoneTask: '待定' }, { acceptanceCriteria: ['标准'] }, { ...task, acceptanceCriteria: [1] }]) {
    assert.equal(outlineView({ ...base, ...invalid }, []), outlineView(base, []))
  }
})
