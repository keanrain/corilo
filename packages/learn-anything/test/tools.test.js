import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEmptyCard, fsrs, Rating } from 'ts-fsrs'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ALL_TOOLS, INGEST_TOOLS, learnMap, learnNote, learnReview, learnVisual } from '../src/host/tools.js'
import * as store from '../src/host/store.js'
import { canonicalHash, readMapSnapshot, readNoteSnapshot, saveMapSnapshot } from '../src/host/model.js'
import { sqliteIdentity } from '../src/host/sqlite-store.js'
import { withDecisionConfig } from '../src/host/gemini-service.js'

const day = 86_400_000
const invalid = { status: 400, code: 'INVALID_REQUEST' }
const plan = {
  action: 'save', goal: '统计独立访客', domain: 'procedural',
  chapters: [{ title: '订单', kps: [
    { id: 'count', title: '计数', prerequisites: ['nulls'] }, { id: 'nulls', title: '空值' },
  ] }],
}
const solve = { action: 'record', kpId: 'count', kind: 'independent', source: 'learner_action', summary: '独立处理两位游客', artifact: 'playground/orders.sql' }

async function workspace(t, course = plan) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-tools-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  let instant = Date.parse('2026-10-16T08:00:00Z')
  const env = { cwd, sessionId: 'tutor-1', now: () => new Date(instant) }
  if (course) await learnMap.execute(course, env)
  return {
    env, advance: ms => { instant += ms },
    kp: (id = 'count') => store.requireKp(cwd, id),
    reviews: () => store.readJson(store.paths(cwd).reviews, null),
    record: (event = {}) => learnReview.execute({ ...solve, ...event }, env),
    revision: () => sqliteIdentity(store.paths(cwd).database).revision,
  }
}

test('all eight native schemas compile, one-off reads leave an empty workspace untouched', async t => {
  const { env } = await workspace(t, null)
  assert.deepEqual(ALL_TOOLS.map(d => d.name), ['learn_map', 'learn_note', 'learn_review', 'learn_visual'])
  assert.equal(INGEST_TOOLS.length, 4)
  for (const definition of [...ALL_TOOLS, ...INGEST_TOOLS]) {
    const tool = defineTool({ name: definition.name, description: definition.description, parameters: definition.parameters,
      output: { schema: { type: 'json' }, render: () => [] }, execute: definition.execute })
    assert.ok(tool.parameters.properties)
  }
  assert.equal(learnReview.managesTransaction, true)
  assert.equal(learnVisual.readOnly, true)
  assert.equal(learnVisual.isConcurrencySafe, true)
  const map = await learnMap.execute({ action: 'read' }, env)
  assert.equal(map.stats, null)
  assert.match(map.text, /尚无课程/)
  assert.match((await learnReview.execute({ action: 'due' }, env)).text, /暂无到期保鲜项/)
  assert.equal(await store.backend(env.cwd), 'empty')
})

test('course save and profile are atomic, resume updates stay separate from map revision and reused IDs keep work', async t => {
  const { env, kp, record } = await workspace(t, null)
  const learner = { background: '读过 SQL', style: '先举例', strengths: ['聚合'], watchouts: ['整数除法'] }
  await assert.rejects(learnMap.execute({ ...plan, learner: { style: 'x'.repeat(501) } }, env), invalid)
  assert.equal(await store.backend(env.cwd), 'empty')
  const save = await learnMap.execute({ ...plan, learner }, env)
  assert.equal(save.didSaveGoal, plan.goal)
  assert.match(save.text, /^学习路线 · 已保存「统计独立访客」（2 个知识点）/)
  assert.equal(save.stats.current.id, 'nulls')
  const resume = { kpId: 'count', headline: '空表', lastAccomplished: '数清游客', nextStep: '试空表', openQuestion: '为何为零？', artifacts: [solve.artifact] }
  const before = await readMapSnapshot(env.cwd)
  await learnMap.execute({ action: 'update', resume, learnerPatch: { removeWatchout: '整数除法', addStrength: '去重', addWatchout: '空表' } }, env)
  const state = await readMapSnapshot(env.cwd)
  assert.equal(state.revision, before.revision)
  assert.deepEqual(state.view.learner, { ...learner, strengths: ['聚合', '去重'], watchouts: ['空表'] })
  const read = await learnMap.execute({ action: 'read' }, env)
  assert.match(read.text, /^学习路线 · 统计独立访客（0\/2 已证实）\n接着上次学 \[count\] 空表/)
  for (const token of [solve.artifact, '试空表', '为何为零？', '去重', '计数']) assert.ok(read.text.includes(token))
  await assert.rejects(learnMap.execute({ action: 'update', kpId: 'count', status: 'skipped', resume: { kpId: 'other' } }, env), invalid)
  assert.equal((await kp()).status, 'unread')
  await learnNote.execute({ action: 'save', kpId: 'count', intuition: '不重复计数' }, env)
  await record()
  const rewritten = await learnMap.execute({ ...plan, expected: (await readMapSnapshot(env.cwd)).revision }, env)
  assert.equal((await kp()).capability.lastLevel, 2)
  assert.equal((await kp()).notebook.intuition, '不重复计数')
  const changed = await learnMap.execute({ action: 'update', kpId: 'count', status: 'skipped', expected: rewritten.revision, resume: null }, env)
  assert.equal(changed.stats.total, 1)
  assert.equal(changed.stats.resume, null)
  assert.equal((await kp()).statusSource, 'system')
})

test('invalid course and resume requests never publish a partial route', async t => {
  const { env, revision } = await workspace(t)
  const before = revision()
  for (const args of [
    { action: 'save' }, { ...plan, goal: '' }, { ...plan, domain: 'fictional' }, { ...plan, resume: null },
    { action: 'update' }, { action: 'update', kpId: 'count' }, { action: 'update', status: 'fluent' },
    { action: 'update', resume: { kpId: 'count', artifacts: ['../private'] } },
    ...[
      [{ id: '../a', title: 'A' }], [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }],
      [{ id: 'a', title: 'A', prerequisites: ['missing'] }], [{ id: 'a', title: 'A', prerequisites: ['a'] }],
    ].map(kps => ({ ...plan, chapters: [{ title: 'Chapter', kps }] })),
  ]) await assert.rejects(learnMap.execute({ ...args, expected: (await readMapSnapshot(env.cwd)).revision }, env), invalid)
  assert.equal(revision(), before)
})

test('notes allow free edits and individual removals, with escaped Markdown and a byte limit on the merged notebook', async t => {
  const { env, kp } = await workspace(t)
  const save = patch => learnNote.execute({ action: 'save', kpId: 'count', ...patch }, env)
  const entries = [{ kind: 'aha', text: 'NULL 不计数' }, { kind: 'work', text: '<b>草稿</b>' }]
  const added = await save({ intuition: '解释来自导师整理', addEntries: entries })
  assert.match(added.text, /^学习记录 · 已记入「计数」/)
  const first = (await kp()).notebook.entries[0]
  const read = await learnNote.execute({ action: 'read', kpId: 'count' }, env)
  assert.match(read.text, /^学习记录 · 「计数」（2 条记录）/)
  assert.ok(read.text.includes(first.id))
  await save({ expected: read.revision, removeEntryIds: [first.id], intuition: '' })
  const single = await learnNote.execute({ action: 'export', kpId: 'count' }, env)
  assert.match(single.text, /^学习记录 · 已导出 Markdown（count.md）\n# 计数/)
  assert.doesNotMatch(single.text, /NULL 不计数|<b>|解释来自导师/)
  assert.ok(single.text.includes('\\<b\\>'))
  assert.match((await learnNote.execute({ action: 'export' }, env)).text, /learn-notes\.md[\s\S]+空值/)
  for (const patch of [
    {}, { intuition: 'x'.repeat(4001) }, { removeEntryIds: [first.id] }, { addEntries: [{ ...entries[0], id: first.id }] },
    { addEntries: [{ kind: 'fake', text: 'x' }] }, { addEntries: [{ kind: 'work', text: 'x'.repeat(1501) }] },
    { addEntries: Array(21).fill(entries[0]) },
  ]) await assert.rejects(save(patch), invalid)
  const addEntries = Array(20).fill({ kind: 'work', text: '字'.repeat(1500) })
  await save({ addEntries })
  const before = await kp()
  await assert.rejects(save({ addEntries }), { status: 413, code: 'NOTE_LIMIT_EXCEEDED', maxBytes: 180_000 })
  assert.deepEqual(await kp(), before)
  assert.equal(before.evidence.length, 0)
})

test('invalid evidence, path traversal and empty retrieval grades do not reach the decision service or storage', async t => {
  const { env, record, revision } = await workspace(t)
  const before = revision()
  let calls = 0
  env.recentDialogue = () => 'hello'
  await withDecisionConfig({ enabled: true, service: { decide: () => { calls++ } } }, async () => {
    for (const patch of [
      { kind: 'recall' }, { kind: 'recall', recall: 'none' }, { kind: 'other' }, { assistance: 'some' },
      { source: 'teacher' }, { recall: 'bad' }, { summary: ' ' }, { summary: 'a'.repeat(401) },
      { kpId: '../x' }, { requestId: 'bad/key' }, { requestId: 'x'.repeat(121) }, { artifact: '/a' },
      { artifact: 'playground/../.learn/x' }, { artifact: 'a'.repeat(241) }, { watchout: 'x'.repeat(201) },
      { activeDifficulty: 'x'.repeat(241) },
    ]) await assert.rejects(record(patch), invalid)
    await assert.rejects(record({ kpId: 'absent' }), { status: 404 })
  })
  assert.equal(calls, 0)
  assert.equal(revision(), before)
})

test('self-report and manual fluency remain distinct from evidence and survive rereads without FSRS drift', async t => {
  const { env, kp, record, reviews } = await workspace(t)
  const { revision } = await readMapSnapshot(env.cwd)
  await saveMapSnapshot(env.cwd, { expected: revision, patch: { kpStatus: { id: 'count', status: 'fluent' } } })
  const prev = await kp()
  await record({ kind: 'transfer', source: 'self_report', recall: 'easy', watchout: 'NULL', activeDifficulty: '空表' })
  const self = await record({ kind: 'recall', source: 'self_report', recall: 'forgot', watchout: 'NULL' })
  assert.equal(self.stats.mastered, 0)
  assert.equal(self.stats.selfMarkedFluent, 1)
  const updated = await kp()
  assert.deepEqual(updated.capability, { ...prev.capability, activeDifficulty: '空表' })
  assert.equal(updated.statusSource, 'learner')
  assert.deepEqual(updated.evidence.map(e => e.level), [0, 0])
  assert.deepEqual((await store.requireCourse(env.cwd)).learner.watchouts, ['NULL'])
  assert.equal(await reviews(), null)
  await record({ kind: 'guided', activeDifficulty: '' })
  assert.equal((await kp()).statusSource, 'learner')
  assert.equal((await kp()).capability.activeDifficulty, '')
  const result = await record({ kind: 'transfer' })
  assert.equal(result.stats.mastered, 1)
  assert.equal(result.stats.selfMarkedFluent, 0)
  assert.equal((await kp()).statusSource, 'system')
  const card = await reviews()
  await record({ kind: 'recall', source: 'self_report', recall: 'hard' })
  assert.deepEqual(await reviews(), card)
  assert.equal((await kp()).capability.verified, true)
})

test('neutral first scheduling, attempted retrieval and verified capability progress independently', async t => {
  const { env, advance, kp, record, reviews } = await workspace(t)
  const scheduler = fsrs({ enable_short_term: false })
  const baseline = scheduler.next(createEmptyCard(env.now()), env.now(), Rating.Good).card
  const initial = await record()
  assert.equal(initial.ensureReminder, undefined)
  assert.equal(initial.stats.mastered, 0)
  assert.equal((await kp()).capability.lastLevel, 2)
  const baselineTime = env.now().toISOString()
  const toJSON = obj => JSON.parse(JSON.stringify(obj))
  const card = async () => (await reviews()).cards.count.card
  assert.deepEqual(await card(), toJSON(baseline))
  assert.equal((await record({ kpId: 'nulls', summary: '独立区分空值' })).ensureReminder, undefined)
  advance(5000)
  await record({ summary: '再处理一个样本' })
  assert.deepEqual(await card(), toJSON(baseline))
  advance(day)
  const before = (await kp()).capability
  assert.notEqual(before.lastIndependentAt, baselineTime)
  const failed = await record({ kind: 'recall', recall: 'forgot', assistance: 'hint', activeDifficulty: '空表' })
  assert.equal(failed.stats.mastered, 0)
  const failure = scheduler.next(baseline, env.now(), Rating.Again).card
  assert.deepEqual(await card(), toJSON(failure))
  const missed = (await kp()).capability
  assert.equal(missed.peakLevel, 2)
  assert.equal(missed.lastLevel, 1)
  assert.equal(missed.lastIndependentAt, before.lastIndependentAt)
  advance(5 * 60_000)
  await record({ kind: 'transfer', recall: 'good', summary: '刚刚听过提示，又做了一遍' })
  const retry = (await kp()).capability
  assert.equal(retry.verified, false)
  assert.equal(retry.lastLevel, 2)
  assert.equal(retry.activeDifficulty, '空表')
  let prior = scheduler.next(failure, env.now(), Rating.Good).card
  for (const [recall, rating, level] of [['hard', Rating.Hard, 3], ['easy', Rating.Easy, 4]]) {
    advance(day)
    await record({ kind: 'recall', recall, summary: '重新辨认空值边界' })
    prior = scheduler.next(prior, env.now(), rating).card
    assert.deepEqual(await card(), toJSON(prior))
    const success = (await kp()).capability
    assert.equal(success.lastLevel, level)
    assert.equal(success.verified, true)
    assert.equal(success.activeDifficulty, '')
  }
  await record({ kind: 'guided', assistance: 'partial', summary: '新边界得到部分提示' })
  const guided = (await kp()).capability
  assert.equal(guided.lastLevel, 1)
  assert.equal(guided.peakLevel, 4)
  assert.equal(guided.verified, true)
  assert.deepEqual(await card(), toJSON(prior))
})

test('partial solutions, hints and demonstrations earn no independent grade, including assisted positive recall', async t => {
  const { kp, record, reviews } = await workspace(t)
  const events = [
    { kind: 'guided' }, { kind: 'independent', assistance: 'partial', recall: 'hard' },
    { kind: 'transfer', assistance: 'hint', recall: 'easy' }, { kind: 'transfer', assistance: 'demo', recall: 'good' },
    { kind: 'recall', assistance: 'hint', recall: 'good' },
  ]
  for (const event of events) {
    await record(event)
    assert.equal(await reviews(), null)
  }
  const updated = await kp()
  assert.equal(updated.capability.peakLevel, 1)
  assert.equal(updated.capability.lastIndependentAt, null)
  assert.equal(updated.capability.verified, false)
  assert.deepEqual(updated.evidence.map(e => [e.kind, e.assistance, e.level]), [
    ['guided', 'hint', 1], ['guided', 'partial', 1], ['guided', 'hint', 1], ['guided', 'demo', 0], ['recall', 'hint', 1],
  ])
  await record()
  const card = await reviews()
  await record({ kind: 'guided', assistance: 'demo', recall: 'easy', summary: '完整示范' })
  assert.deepEqual(await reviews(), card)
})

test('a failed recall followed by a full demo records two observations with a single Again rating, even on retries', async t => {
  const { kp, record, reviews, advance } = await workspace(t)
  await record()
  advance(day)
  const combined = { kind: 'recall', assistance: 'demo', recall: 'forgot', requestId: 'miss:1', summary: '未能回忆，导师随后示范' }
  const results = await Promise.all([record(combined), record(combined), record({ ...combined, requestId: 'miss:2' })])
  assert.equal(results.filter(r => r.idempotent).length, 2)
  advance(day)
  assert.equal((await record(combined)).idempotent, true)
  const { capability, evidence } = await kp()
  assert.equal(evidence.length, 3)
  assert.deepEqual(evidence.slice(-2).map(e => [e.kind, e.assistance, e.recall, e.level]), [
    ['recall', 'none', 'forgot', 1], ['guided', 'demo', 'none', 0],
  ])
  assert.equal(capability.lastLevel, 0)
  assert.equal(capability.peakLevel, 2)
  assert.equal(capability.verified, false)
  const { card } = (await reviews()).cards.count
  assert.equal(card.reps, 2)
  assert.equal(card.lapses, 1)
})

test('request and session deduplication use stable host call identities and the pre-decision content fingerprint', async t => {
  const { env, kp, record, advance, revision } = await workspace(t)
  env.callId = 'retry#123'
  await record({ summary: ' 独立处理两位游客 ' })
  const initial = revision()
  const event = (await kp()).evidence[0]
  assert.match(event.requestId, /^[a-zA-Z0-9_.:-]{1,120}$/)
  assert.equal(event.dedupeKey, canonicalHash([env.sessionId, solve.kpId, solve.kind, solve.source, 'none', 'none', solve.summary, solve.artifact]))
  advance(299_999)
  assert.equal((await record({ requestId: 'different' })).idempotent, true)
  assert.equal(revision(), initial)
  advance(day)
  assert.equal((await record({ summary: 'adjusted retry' })).idempotent, true)
  assert.equal(revision(), initial)
  assert.equal((await record({ requestId: 'different' })).idempotent, undefined)
  assert.equal((await record({ requestId: 'different', summary: 'regenerated text' })).idempotent, true)
  env.sessionId = 'another-session'
  assert.equal((await record()).idempotent, undefined)
  assert.equal((await kp()).evidence.length, 3)
})

test('reply-local call indices do not dedupe a new attempt, stable request IDs collapse concurrent rewrites', async t => {
  const { env, kp, record, advance, reviews } = await workspace(t)
  env.callId = 'call-0'
  await record()
  advance(day)
  const event = { kind: 'recall', recall: 'hard' }
  await record(event)
  assert.equal((await kp()).evidence.length, 2)
  advance(day)
  const results = await Promise.all(['first', 'regenerated', 'restated'].map(summary =>
    record({ ...event, summary, requestId: 'attempt-3' })))
  assert.equal(results.filter(r => r.idempotent).length, 2)
  assert.equal((await kp()).evidence.length, 3)
  assert.equal((await reviews()).cards.count.card.reps, 3)
})

const honestyReply = (probability = 0) => ({ answers: {
  only_echoed_hint: { noul: probability }, lacks_independent_evidence: { noul: 0 },
} })

test('a delayed decision runs outside the workspace queue and both dedupe checks guard simultaneous retries', { timeout: 5000 }, async t => {
  const { env, kp, record, reviews, revision } = await workspace(t)
  env.recentDialogue = () => 'Learner: 我自己运行了这个查询'
  const waiting = Promise.withResolvers(), entered = Promise.withResolvers()
  let calls = 0
  const service = { async decide() {
    if (++calls === 3) entered.resolve()
    await waiting.promise
    return honestyReply()
  } }
  const initial = revision()
  await withDecisionConfig({ enabled: true, service, timeoutMs: 3000 }, async () => {
    const first = { requestId: 'once', recall: 'good', watchout: '不重复计数' }
    const pending = Promise.all([record(first), record({ ...first }), record({ ...first, requestId: 'again' })])
    await entered.promise
    try {
      await learnNote.execute({ action: 'save', kpId: 'count', addEntries: [{ kind: 'aha', text: '并发的新笔记' }] }, env)
      assert.equal(revision(), initial + 1, 'note saved while all three decisions were waiting')
    } finally {
      waiting.resolve()
    }
    const results = await pending
    assert.equal(results.filter(r => r.idempotent).length, 2)
    assert.equal(results.filter(r => r.ensureReminder).length, 0)
    assert.equal((await record(first)).idempotent, true)
  })
  assert.equal(calls, 3, 'preflight duplicates never invoke a decision')
  assert.equal(revision(), initial + 2)
  const updated = await kp()
  assert.equal(updated.notebook.entries[0].text, '并发的新笔记')
  assert.equal(updated.evidence.length, 1)
  assert.equal(updated.capability.verified, false)
  assert.equal((await reviews()).cards.count.card.reps, 1)
})

test('honesty checks are opt-in, skip guided work, downgrade before grading and honor cancellation', async t => {
  const { env, kp, record, reviews, revision } = await workspace(t)
  const payloads = []
  env.recentDialogue = () => 'Tutor: 示范过这条 SQL\nLearner: 我重复一遍'
  const service = { async decide({ input }) { payloads.push(JSON.parse(input)); return honestyReply(0.95) } }
  await withDecisionConfig({ service }, () => record({ kind: 'transfer', kpId: 'nulls' }))
  assert.equal(payloads.length, 0)
  const before = await reviews()
  await withDecisionConfig({ service, enabled: true }, async () => {
    const transfer = { kind: 'transfer', recall: 'easy' }
    const response = await record(transfer)
    assert.match(response.text, /提示/)
    assert.equal((await record(transfer)).idempotent, true)
    await record({ kind: 'guided' })
    await record({ source: 'self_report' })
    await record({ assistance: 'partial' })
  })
  assert.equal(payloads.length, 1)
  assert.equal(payloads[0].claim.assistance, 'none')
  assert.equal(payloads[0].claim.artifact, solve.artifact)
  const updated = await kp()
  assert.equal(updated.evidence[0].kind, 'guided')
  assert.equal(updated.evidence[0].assistance, 'hint')
  assert.equal(updated.capability.verified, false)
  assert.deepEqual(await reviews(), before)

  const controller = new AbortController()
  env.signal = controller.signal
  const rev = revision()
  const cancel = { async decide() { controller.abort(); return honestyReply() } }
  await assert.rejects(withDecisionConfig({ service: cancel, enabled: true }, () => record({ summary: '中止' })), { name: 'AbortError' })
  assert.equal(revision(), rev)
})

test('the rolling evidence window keeps the peak and the newest entries without changing notebook revision', async t => {
  const { env, kp, record } = await workspace(t)
  const before = await readNoteSnapshot(env.cwd, 'count')
  await record({ kind: 'transfer', summary: '关键迁移' })
  for (let n = 1; n <= 32; n++) await record({ kind: 'guided', summary: '提示 ' + n })
  const { evidence } = await kp()
  assert.equal(evidence.length, 30)
  assert.equal(evidence[0].summary, '关键迁移')
  assert.equal(evidence.at(-1).summary, '提示 32')
  assert.equal((await readNoteSnapshot(env.cwd, 'count')).revision, before.revision)
})

test('due review includes the most overdue point, local partners, context and optional decision picks', async t => {
  const kps = ['start', 'z', 'b', 'a', 'h', 'j', 'k', 'skip', 'new'].map(id => ({ id, title: 'Point ' + id }))
  const { env, advance, record } = await workspace(t, {
    ...plan, chapters: [{ title: 'A', kps: kps.slice(0, 3) }, { title: 'B', kps: kps.slice(3) }],
  })
  await record({ kpId: 'start', activeDifficulty: '重复访客' })
  await learnNote.execute({ action: 'save', kpId: 'start', intuition: '先看字段', addEntries: [{ kind: 'pitfall', text: '不能漏掉游客' }] }, env)
  const fading = await learnReview.execute({ action: 'due' }, env)
  assert.match(fading.text, /0 项到期[\s\S]+即将到期 \[start\]/)
  advance(day)
  for (const point of kps.slice(1, -1)) await record({ kpId: point.id })
  await learnMap.execute({ action: 'update', kpId: 'skip', status: 'skipped', expected: (await readMapSnapshot(env.cwd)).revision }, env)
  advance(day * 7)
  const local = await learnReview.execute({ action: 'due', limit: 3 }, env)
  assert.match(local.text, /^保鲜回访 · 7 项到期\n优先回访 \[start\].*8 天前.*先看字段.*不能漏掉游客.*重复访客/)
  assert.match(local.text, /可对比复习的知识点 \[b\].*\n可对比复习的知识点 \[z\]/)
  assert.equal(local.stats.due, 7)
  assert.doesNotMatch(local.text, /\[skip\]|\[new\]/)
  let calls = 0
  const service = { async decide({ input, questions }) {
    calls++
    const { candidates } = JSON.parse(input)
    const answers = Object.fromEntries(Object.keys(questions).map((key, i) => [key, { score: candidates[i].title === 'Point j' ? 3 : 0 }]))
    return { answers }
  } }
  await withDecisionConfig({ service, enabled: true }, async () => {
    const remote = await learnReview.execute({ action: 'due', limit: 2 }, env)
    assert.match(remote.text, /可对比复习的知识点 \[j\]/)
    assert.equal(remote.text.split('\n').length, 3)
    await learnMap.execute({ action: 'update', kpId: 'j', status: 'skipped', expected: (await readMapSnapshot(env.cwd)).revision }, env)
    await learnReview.execute({ action: 'due' }, env)
    assert.equal(calls, 2, 'five candidates (> 2 slots) still invoke the service')
    await learnReview.execute({ action: 'due', limit: 1 }, env)
    assert.equal(calls, 2, 'limit=1 (0 slots) does not invoke the service')
  })
  for (const limit of [0, 1.5, 21]) await assert.rejects(learnReview.execute({ action: 'due', limit }, env), invalid)
})

test('a reminder uses the host scheduler only for valid local times and reports unavailable scheduling honestly', async t => {
  const { env } = await workspace(t)
  const remind = time => learnReview.execute({ action: 'remind', time }, env)
  assert.match((await remind('07:30')).text.split('\n')[0], /^保鲜计划 · 尚未设置提醒/)
  const times = []
  env.setReminder = async time => { times.push(time) }
  for (const bad of ['7:30', '24:00', '12:60', '08:00:00', null]) await assert.rejects(remind(bad), invalid)
  const { text, stats } = await remind('07:30')
  assert.equal(text, '保鲜计划 · 每日 07:30 提醒')
  assert.deepEqual(times, ['07:30'])
  assert.equal(stats.goal, plan.goal)
})

test('a native visual tool call returns a compact receipt and a validated simulation or comparison without edits', async t => {
  const { env, revision } = await workspace(t)
  const before = revision()
  const simulation = {
    kind: 'simulate', title: '开关', initial: 'off', scope: '只有两种状态', highlightDiff: true,
    inputs: [{ id: 'power', label: '电源', type: 'toggle', initial: true }],
    states: [{ id: 'off', label: '关', output: '黑' }, { id: 'on', label: '开', output: '亮' }],
    transitions: [{ from: 'off', to: 'on', label: '点亮', when: [{ input: 'power', op: 'eq', value: true }] }],
  }
  const side = {
    kind: 'compare', title: '两种写法', mode: 'side_by_side',
    columns: [{ id: 'a', label: '旧', excerpt: '一份旧稿' }, { id: 'b', label: '新' }],
    dimensions: [{ label: '数据', cells: ['有', '无'] }],
  }
  const concepts = {
    kind: 'compare', title: '奇偶', mode: 'concepts', left: '奇', right: '偶', relation: 'disjoint',
    features: [{ feature: '余数', left: '1', right: '0' }],
    examples: [{ input: '1', left: true, right: false, reason: '奇' }, { input: '2', left: false, right: true, reason: '偶' }],
  }
  const native = defineTool({
    name: learnVisual.name, description: learnVisual.description, parameters: learnVisual.parameters,
    output: { schema: { type: 'json' }, render: () => [] }, execute: learnVisual.execute,
  })
  for (const payload of [simulation, side, concepts]) {
    const { text, visual, stats } = await native.execute(payload, env)
    assert.deepEqual(visual, payload)
    assert.equal(text.split('\n')[0], '心智画布 · ' + payload.title)
    assert.doesNotMatch(text, /一份旧稿/)
    assert.equal(stats.total, 2)
  }
  await assert.rejects(learnVisual.execute({ ...side, columns: [] }, env))
  await assert.rejects(learnVisual.execute({ ...simulation, code: 'run' }, env))
  assert.equal(revision(), before)
})
