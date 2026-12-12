import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { learningOutcomes } from '../eval/learning-outcomes.js'
import { evidence } from './helpers/assessment.js'

const start = '2026-02-01T00:00:00Z'
const due = '2026-02-08T00:00:00Z'
const early = '2026-02-07T23:59:59.999Z'
const late = '2026-02-12T00:00:00Z'
const emptyRate = { passed: 0, denominator: 0, rate: null }

function record(overrides = {}) {
  const e = evidence()
  return { id: 'v' + e.messageSeq, questionHash: 'q' + e.messageSeq, kpId: 'k', modelId: 'm', at: start,
    questionType: 'transfer', novel: true, hintsUsed: 0, verdict: 'correct', evidence: e, ...overrides }
}

test('first opportunity includes assisted answers but distinguishes them from independent failures', () => {
  const rows = Object.freeze([
    record({ at: late }), record({ hintsUsed: 1 }), record({ at: due, verdict: 'partial' }),
    record({ modelId: 'b', confidence: 'guess' }), record({ modelId: 'c', verdict: 'wrong' }),
    record({ modelId: 'd', confidence: 'unsure' }), record({ modelId: 'e', questionType: 'scenario' }),
  ])
  const result = learningOutcomes(rows)
  assert.deepEqual(result.firstTransfer, { passed: 1, denominator: 4, rate: 0.25, assistedOrGuessed: 2, independentFailures: 1 })
  assert.deepEqual(result.firstIndependentTransfer, { passed: 1, denominator: 3, rate: 1 / 3 })
  assert.equal(result.delayedRetest.notYetDue, 1) // The clock starts at the independent attempt.
  assert.equal(result.delayedRetest.missing, 2)
})

test('only the first independent new knowledge question after 168 hours counts, even if it failed', () => {
  const original = record()
  const retest = (extra = {}) => record({ questionType: 'scenario', at: due, ...extra })
  const report = learningOutcomes([
    original, retest({ at: early }), retest({ hintsUsed: 1 }), retest({ confidence: 'guess' }),
    retest({ questionType: 'recall' }), retest({ novel: false }), retest({ evidence: original.evidence }),
    retest({ id: original.id }), retest({ questionHash: original.questionHash }), retest({ at: late }),
    retest({ evidence: { ...evidence(), sessionId: 'later-session' }, verdict: 'wrong' }),
    record({ modelId: 'other', verdict: 'wrong' }), retest({ modelId: 'other', at: '2026-02-08T08:00:00+08:00' }),
  ])
  assert.equal(report.excluded.duplicate, 3)
  assert.equal(report.excluded.notNovel, 1)
  assert.deepEqual(report.delayedRetest, {
    days: 7, eligible: 2, notYetDue: 0, missing: 0, coverage: 1, passed: 1, denominator: 2, rate: 0.5,
    afterInitialPass: { passed: 0, denominator: 1, rate: 0 },
  })
})

test('targets do not cross learner, course, point or model boundaries and missing follow-up is not failure', () => {
  const first = record({ scope: 'learner-course-1' })
  const other = (extra) => record({ at: due, scope: first.scope, questionType: 'contrast', ...extra })
  const rows = [first, other({ scope: 'learner-course-2' }), other({ kpId: 'b' }), other({ modelId: 'b' })]
  const { delayedRetest } = learningOutcomes(rows)
  assert.deepEqual(delayedRetest, { days: 7, eligible: 1, notYetDue: 0, missing: 1, coverage: 0, ...emptyRate, afterInitialPass: emptyRate })
  assert.equal(learningOutcomes([first], { asOf: due }).delayedRetest.missing, 1)
  const cut = learningOutcomes(rows, { asOf: early })
  assert.equal(cut.excluded.afterCutoff, 3)
  assert.equal(cut.delayedRetest.coverage, null)
  assert.equal(cut.delayedRetest.notYetDue, 1)
  assert.throws(() => learningOutcomes(rows, { asOf: '2026-02-30T00:00:00Z' }))
})

test('missing evidence, dates, target, novelty, question identity or hint count cannot become passes', () => {
  const report = learningOutcomes([
    record({ evidence: undefined }), record({ evidence: { ...evidence(), examinerDigest: '' } }),
    record({ at: undefined }), record({ at: '2026-02-01' }), record({ at: '2026-02-29T00:00:00Z' }),
    record({ modelId: '' }), record({ hintsUsed: undefined }), record({ novel: undefined }),
    record({ questionHash: undefined }), record({ verdict: 'deferred' }), record({ factId: 'fact-1' }),
  ])
  assert.deepEqual(report.excluded, { unverified: 2, invalidTime: 3, afterCutoff: 0, otherOrIncomplete: 6, duplicate: 0, notNovel: 0 })
  assert.deepEqual(report.firstIndependentTransfer, emptyRate)
  assert.equal(report.firstTransfer.rate, null)
  assert.equal(learningOutcomes([]).delayedRetest.rate, null)
})

test('CLI defaults to synthetic data, reads only explicit JSON or JSONL and never prints records or parse details', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'outcomes-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const script = fileURLToPath(new URL('../eval/learning-outcomes.js', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' })
  const rows = [record({ answer: 'private', questionHash: undefined, question: 'private 1' }),
    record({ at: due, questionHash: undefined, question: 'private1' })]
  writeFileSync(join(cwd, 'private.json'), JSON.stringify({ verifications: rows }))
  writeFileSync(join(cwd, 'private.jsonl'), rows.map((v) => JSON.stringify(v)).join('\n') + '\n')
  assert.equal(JSON.parse(run().stdout).source, 'synthetic')
  for (const file of ['private.json', 'private.jsonl']) {
    const result = run(file, '--as-of', due)
    assert.equal(result.status, 0)
    assert.doesNotMatch(result.stdout + result.stderr, /private/u)
    assert.deepEqual(JSON.parse(result.stdout), { source: 'offline', ...learningOutcomes(rows, { asOf: due }) })
    assert.equal(JSON.parse(result.stdout).excluded.duplicate, 1)
  }
  writeFileSync(join(cwd, 'private.json'), 'private malformed data')
  const bad = run('private.json')
  assert.equal(bad.status, 1)
  assert.doesNotMatch(bad.stdout + bad.stderr, /private/u)
})
