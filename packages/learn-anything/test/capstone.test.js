import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { paths, readJson, requireCourse, requireKp, withWorkspaceWrite, writeJson } from '../src/host/store.js'
import { readMapSnapshot, saveMapSnapshot } from '../src/host/model.js'
import { learnMap, learnReview } from '../src/host/tools.js'

const capstone = { task: '从新报表筛选成功付款的记录', criteria: ['保留成功付款的订单', '排除取消的订单'] }
const paid = { id: 'paid', title: '付款成功的状态码', servesCriteria: ['c1', 'c2'] }
const plan = { action: 'save', goal: '独立核对付款报表', chapters: [{ title: '付款记录', kps: [paid] }], capstone }
const first = new Date('2026-11-16T08:00:00Z')
const next = new Date('2026-11-19T08:00:00Z')
const invalid = { status: 400, code: 'INVALID_REQUEST' }

async function workspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-capstone-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  return { cwd, now: () => first }
}

test('one criterion changes independently of its siblings, the notebook and verified progress', async t => {
  const env = await workspace(t)
  await learnMap.execute(plan, env)
  const initial = await readMapSnapshot(env.cwd)
  const [c1, c2] = initial.view.capstone.criteria
  assert.deepEqual(c1, { id: 'c1', text: capstone.criteria[0], status: 'open', note: '', updatedAt: first.toISOString() })
  env.now = () => next
  const result = await learnMap.execute({ action: 'update', expected: initial.revision,
    criterion: { id: 'c2', status: 'met', note: '核对原始退单' } }, env)
  assert.match(result.text, /^学习路线 · 已更新「排除取消的订单」/)
  assert.equal(result.stats.mastered, 0)
  const { view, revision } = await readMapSnapshot(env.cwd)
  assert.notEqual(initial.revision, revision)
  assert.deepEqual(view.capstone.criteria, [c1, { ...c2, status: 'met', note: '核对原始退单', updatedAt: next.toISOString() }])
  assert.deepEqual((await requireKp(env.cwd, 'paid')).evidence, [])
  await assert.rejects(saveMapSnapshot(env.cwd, { expected: initial.revision, patch: { capstone } }), { status: 409, code: 'REVISION_CONFLICT' })
  await learnMap.execute({ ...plan, expected: revision }, env)
  assert.deepEqual((await requireCourse(env.cwd)).capstone, view.capstone)
  await learnReview.execute({ action: 'record', kpId: 'paid', kind: 'transfer', summary: '对另一种格式的报表完成筛选' }, env)
  assert.deepEqual((await requireCourse(env.cwd)).capstone, view.capstone, 'mastery never signs off unrelated criteria')
  await learnMap.execute({ action: 'update', expected: (await readMapSnapshot(env.cwd)).revision,
    criterion: { id: 'c2', status: 'open', note: '' } }, env)
  assert.deepEqual((await requireCourse(env.cwd)).capstone.criteria[1], { ...c2, updatedAt: next.toISOString() })
})

test('legacy task projection accepts incremental edits without deleting v0.3 fields or reviving cleared tasks', async t => {
  const env = await workspace(t)
  const p = paths(env.cwd)
  const raw = {
    version: 1, goal: plan.goal, capstoneTask: capstone.task, acceptanceCriteria: capstone.criteria,
    chapters: [{ id: 'ch1', title: '付款', kpIds: ['paid'] }], createdAt: first.toISOString(),
  }
  await withWorkspaceWrite(env.cwd, async () => {
    await writeJson(p.course, raw)
    await writeJson(p.kp('paid'), { id: 'paid', title: paid.title, kind: 'information', facts: [] })
  })
  const { text } = await learnMap.execute({ action: 'read' }, env)
  assert.match(text, /\[c1 open\] 保留成功付款的订单/)
  assert.deepEqual(await requireCourse(env.cwd), raw)
  await learnMap.execute({ action: 'update', expected: (await readMapSnapshot(env.cwd)).revision,
    criterion: { id: 'c1', status: 'met' } }, env)
  const updated = await requireCourse(env.cwd)
  assert.deepEqual(updated.acceptanceCriteria, capstone.criteria)
  assert.equal(updated.capstoneTask, capstone.task)
  assert.equal(updated.capstone.criteria[0].status, 'met')
  assert.equal(updated.capstone.criteria[1].status, 'open')
  await saveMapSnapshot(env.cwd, { patch: { capstone: null } })
  assert.equal((await readMapSnapshot(env.cwd)).view.capstone, null)
  assert.equal((await requireCourse(env.cwd)).capstoneTask, capstone.task)
})

test('reordered string criteria and object edits keep Web IDs, proof and KP links', async t => {
  const env = await workspace(t)
  await learnMap.execute(plan, env)
  const original = await readMapSnapshot(env.cwd)
  const webId = 'c-1034-5678'
  const webCriterion = { id: webId, text: '核对付费人次', status: 'met', note: '账单复核通过' }
  const chapters = [{ title: '付款记录', kps: [{ ...paid, servesCriteria: ['c1', webId] }] }]
  const saved = await saveMapSnapshot(env.cwd, { expected: original.revision, patch: {
    chapters, capstone: { ...capstone, criteria: [original.view.capstone.criteria[0], webCriterion] },
  } }, first)
  env.now = () => next
  const read = await learnMap.execute({ action: 'read' }, env)
  assert.match(read.text, /\[c-1034-5678 met\] 核对付费人次/)
  const proof = saved.view.capstone.criteria[1]
  const reordered = [webCriterion.text, '额外步骤', capstone.criteria[0]]
  await learnMap.execute({ ...plan, chapters, expected: saved.revision, capstone: { ...capstone, criteria: reordered } }, env)
  const { revision, view } = await readMapSnapshot(env.cwd)
  assert.deepEqual(view.capstone.criteria.map(c => c.id), [webId, 'c2', 'c1'])
  assert.deepEqual(view.capstone.criteria[0], proof)
  assert.deepEqual(view.chapters[0].kps[0].servesCriteria, ['c1', webId])
  const criteria = view.capstone.criteria.map(({ id, text }) => ({ id, text })).reverse()
  await learnMap.execute({ ...plan, chapters, expected: revision, capstone: { ...capstone, criteria } }, env)
  const again = await readMapSnapshot(env.cwd)
  assert.deepEqual(again.view.capstone.criteria[2], proof)
  assert.deepEqual(again.view.chapters[0].kps[0].servesCriteria, ['c1', webId])
})

test('changing a criterion or its task clears old proof even if the editor echoes it', async t => {
  const env = await workspace(t)
  const criteria = capstone.criteria.map((text, i) => ({ id: 'c' + (i + 1), text, status: 'met', note: 'proof ' + i }))
  const base = await saveMapSnapshot(env.cwd, { patch: {
    goal: plan.goal, chapters: plan.chapters, capstone: { ...capstone, criteria },
  } }, first)
  const update = (expected, value) => saveMapSnapshot(env.cwd, { expected, patch: { capstone: value } }, next)
  const [one, two] = base.view.capstone.criteria
  const changed = { ...one, text: '检查账单完整性' }
  const saved = await update(base.revision, { ...capstone, criteria: [changed, { ...two, text: ' ' + two.text + ' ' }] })
  assert.deepEqual(saved.view.capstone.criteria, [
    { ...changed, status: 'open', note: '', updatedAt: next.toISOString() }, two,
  ])
  const replaced = await update(saved.revision, { task: '另一项任务', criteria: saved.view.capstone.criteria })
  assert.deepEqual(replaced.view.capstone.criteria.map(c => [c.status, c.note]), [['open', ''], ['open', '']])
  // An implicit new ID may not silently redirect c1 to an unrelated criterion.
  await assert.rejects(update(replaced.revision, { task: '另一项任务', criteria: ['另一项标准', two.text] }), invalid)
  assert.equal((await readMapSnapshot(env.cwd)).revision, replaced.revision)
})

test('invalid standards and unknown references fail before creating or editing knowledge points', async t => {
  const env = await workspace(t)
  const withoutRefs = [{ title: '测试', kps: [{ id: 'other', title: 'Other' }] }]
  for (const item of [
    { task: '' }, { task: 'A' }, { criteria: ['No task'] }, { ...capstone, task: 'a'.repeat(301) },
    ...[[], [' '], [false], ['重复', ' 重复'], ['字'.repeat(201)], Array.from({ length: 9 }, (_, i) => String(i))]
      .map(criteria => ({ task: '核对记录', criteria })),
  ]) await assert.rejects(learnMap.execute({ ...plan, chapters: withoutRefs, capstone: item }, env), invalid)
  await assert.rejects(learnMap.execute({ ...plan, capstone: { ...capstone, criteria: ['仅一条标准'] } }, env), invalid)
  assert.equal(await readJson(paths(env.cwd).kp('other'), null), null)
  assert.equal(await readMapSnapshot(env.cwd), null)
  await learnMap.execute(plan, env)
  const before = await requireCourse(env.cwd)
  const { revision } = await readMapSnapshot(env.cwd)
  for (const criterion of [{ id: 'unknown', status: 'open' }, { id: 'c1', status: 'closed' }, { id: 'c1', status: 'met', note: 'A'.repeat(401) }]) {
    await assert.rejects(learnMap.execute({ action: 'update', expected: revision, kpId: 'paid', status: 'skipped', criterion }, env), invalid)
  }
  assert.deepEqual(await requireCourse(env.cwd), before)
  assert.equal((await requireKp(env.cwd, 'paid')).status, 'unread')
})
