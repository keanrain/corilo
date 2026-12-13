import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { learningOutcomes } from '../eval/learning-outcomes.js'
import { artifact, query, sqlResults, goal, independent, demo, forgot, bookmark, note } from '../eval/sql.js'
import { learnerDocument } from '../eval/learner-store.js'
import { learnMap, learnReview, learnNote } from '../src/host/tools.js'
import { grade } from '../src/host/review.js'
import { Rating } from 'ts-fsrs'

const start = '2026-02-01T00:00:00Z'
const next = '2026-02-02T01:00:00Z'
const due = '2026-02-08T00:00:00Z'
const early = '2026-02-07T23:59:59.999Z'
const end = '2026-02-09T00:00:00Z'
const begin = { type: 'start', id: 's', scope: 'a', at: start, useDecisions: false }
const attempt = (id, at, patch = {}) => ({
  scope: 'a', type: 'attempt', kpId: 'k', id, taskId: id, at,
  novel: true, transfer: true, assisted: false, passed: true, loggedKind: 'transfer', ...patch,
})
const visit = { type: 'return', id: 'r', scope: 'a', at: next, resumedAt: '2026-02-02T01:01:15Z', voluntary: true }
const action = { type: 'action', id: 'a', scope: 'a', at: start, turn: 2 }
function temp(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'tutor-outcomes-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return cwd
}

test('offline audits separate first action, help after copying, next-day recovery and voluntary return by decision arm', () => {
  const assisted = attempt('h', start, { assisted: true })
  const rows = [begin, action, assisted, visit, { ...begin, scope: 'b', useDecisions: true },
    { ...action, scope: 'b', turn: 4 }, { ...assisted, scope: 'b', loggedKind: 'guided' },
    { ...visit, scope: 'b', voluntary: false, resumedAt: undefined }]
  const report = learningOutcomes(rows, { asOf: end })
  assert.deepEqual(report.overall.firstActionTurns, { count: 2, mean: 3 })
  assert.deepEqual(report.overall.nextDayResumeSeconds, { count: 1, mean: 75 })
  assert.deepEqual(report.overall.voluntaryNextDay, { count: 1, denominator: 2, rate: 0.5 })
  assert.equal(report.overall.assistedMisclassified.rate, 0.5)
  assert.equal(report.byUseDecisions.false.assistedMisclassified.rate, 1)
  assert.equal(report.byUseDecisions.true.assistedMisclassified.rate, 0)
  assert.equal(learningOutcomes(rows, { asOf: next }).overall.voluntaryNextDay.rate, null)
})

test('only the first novel task after 168 h counts, even if assisted or failed, and missing follow-ups remain separate', () => {
  const rows = [begin, attempt('first', start), attempt('tooSoon', early), attempt('repeat', due, { taskId: 'first' }),
    attempt('notNovel', due, { novel: false }), attempt('other', due, { transfer: false }),
    attempt('fail', '2026-02-08T08:00:00+08:00', { passed: false }), attempt('retry', end),
    attempt('old', start, { kpId: 'b' }), attempt('help', due, { kpId: 'b', assisted: true }),
    attempt('new', start, { kpId: 'c' }), attempt('ok', due, { kpId: 'c' }),
    attempt('missing', start, { kpId: 'd' }), attempt('waiting', end, { kpId: 'e' })]
  assert.deepEqual(learningOutcomes(rows).overall.delayedTransfer, {
    hours: 168, eligible: 4, notYetDue: 1, missing: 1, coverage: 0.75, count: 1, denominator: 3, rate: 1 / 3,
  })
  assert.equal(learningOutcomes(rows, { asOf: early }).overall.delayedTransfer.eligible, 0)
  assert.equal(learningOutcomes(rows, { asOf: due }).overall.delayedTransfer.eligible, 4)
  assert.equal(learningOutcomes([begin, attempt('t', start)], { asOf: due }).overall.delayedTransfer.rate, null)
})

test('malformed time, unknown help, duplicate ids, unrelated learners and later events never create a pass', () => {
  const rows = [begin, begin, attempt('i', start), attempt('i', due), attempt('x', due, { assisted: null }),
    attempt('y', due, { scope: 'other' }), attempt('z', end), { ...visit, resumedAt: start }, { ...action, at: '2026-02-30T00:00:00Z' }]
  const report = learningOutcomes(rows, { asOf: due })
  assert.deepEqual(report.excluded, { invalid: 3, duplicate: 2, afterCutoff: 1, noStart: 1 })
  assert.equal(report.overall.delayedTransfer.missing, 1)
  assert.throws(() => learningOutcomes([], { asOf: '2026-02-30T00:00:00Z' }))
})

test('outcome CLI reads redacted JSONL, marks synthetic data and never echoes bad inputs', t => {
  const path = join(temp(t), 'records.jsonl')
  const run = (...args) => spawnSync(process.execPath, ['eval/learning-outcomes.js', ...args], { encoding: 'utf8' })
  assert.equal(JSON.parse(run().stdout).source, 'synthetic')
  writeFileSync(path, [begin, action].map(r => JSON.stringify(r)).join('\n'))
  assert.equal(JSON.parse(run(path).stdout).overall.firstActionTurns.mean, 2)
  writeFileSync(path, 'sensitive example')
  const bad = run(path)
  assert.equal(bad.status, 1)
  assert.doesNotMatch(bad.stderr + bad.stdout, /sensitive example/)
})

async function lesson(t) {
  const cwd = temp(t)
  const env = { cwd, sessionId: 'lesson', now: () => new Date(start) }
  await learnMap.execute(goal, env)
  return { cwd, env, tomorrow: { ...env, sessionId: 'back', now: () => new Date(next) },
    point: () => learnerDocument(cwd, 'kp/buyers'), reviews: () => learnerDocument(cwd, 'reviews') }
}

test('SQL counterexample and saved learner work survive a fresh SQLite read', async t => {
  assert.deepEqual(sqlResults(), { oneGuest: [3, 3], twoGuests: [3, 4], noPaid: [0, 0] })
  const { cwd, env, point } = await lesson(t)
  mkdirSync(join(cwd, 'playground'))
  writeFileSync(join(cwd, artifact), query)
  await learnNote.execute(note, env)
  await learnReview.execute(independent, env)
  assert.equal(readFileSync(join(cwd, point().evidence[0].artifact), 'utf8'), query)
  assert.equal(point().evidence[0].source, 'learner_action')
  assert.equal(point().evidence[0].assistance, 'none')
  assert.equal(point().notebook.intuition, note.intuition)
  assert.equal(point().capability.verified, false)
})

test('a skilled learner can jump directly to a new transfer task', async t => {
  const { env, point } = await lesson(t)
  const result = await learnReview.execute({ ...independent, kind: 'transfer', artifact: undefined,
    summary: '学习者独立将同一规则迁移到退款后零有效订单的报表。' }, env)
  assert.equal(result.stats.mastered, 1)
  assert.equal(point().capability.peakLevel, 3)
  assert.equal(point().evidence.length, 1)
})

test('a requested full demonstration cannot advance peak, verification or FSRS', async t => {
  const { env, point, reviews } = await lesson(t)
  await learnReview.execute(demo, env)
  assert.equal(point().capability.peakLevel, 0)
  assert.equal(point().evidence[0].level, 0)
  assert.equal(point().capability.verified, false)
  assert.equal(reviews()?.cards?.buyers, undefined)
})

test('stopping stores a non-spoiler anchor accessible in a new session without adding a grade', async t => {
  const { env, tomorrow, point } = await lesson(t)
  await learnMap.execute(bookmark, env)
  const state = await learnMap.execute({ action: 'read' }, tomorrow)
  assert.equal(state.stats.resume.headline, bookmark.resume.headline)
  assert.doesNotMatch(state.stats.resume.headline, /guest|COALESCE|COUNT|临时标签/i)
  assert.equal(point().evidence.length, 0)
})

test('forgetting next day followed by a hint records Again exactly once and preserves the unverified peak', async t => {
  const { env, tomorrow, point, reviews } = await lesson(t)
  await learnReview.execute(independent, env)
  const baseline = point().capability
  const expected = grade(reviews(), 'buyers', Rating.Again, tomorrow.now())
  await learnReview.execute(forgot, tomorrow)
  assert.equal((await learnReview.execute(forgot, tomorrow)).idempotent, true)
  assert.equal(point().evidence.length, 2)
  assert.equal(point().capability.peakLevel, 2)
  assert.equal(point().capability.lastIndependentAt, baseline.lastIndependentAt)
  assert.equal(point().capability.verified, false)
  assert.deepEqual(reviews().cards.buyers.card, JSON.parse(JSON.stringify(expected)))
})
