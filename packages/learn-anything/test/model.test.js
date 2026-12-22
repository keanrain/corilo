import { test } from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateStore } from '../src/host/migrate.js'
import * as store from '../src/host/store.js'
import {
  LIMITS, applyLearnerPatch, assessEvidence, buildResume, canonicalHash, computeLearnStats, currentKp, exportNoteMarkdown, kpFreshnessMap, kpNeedsRefresh, mapRevision,
  mergeCourseForWrite, mergeKpForWrite, normalizeCourse, normalizeKp, noteRevision, patchLearnerProfile,
  readMapSnapshot, readNoteSnapshot, saveMapSnapshot, saveNoteSnapshot, saveResumeSnapshot, validateArtifactPath, validateChaptersDag,
} from '../src/host/model.js'

const now = new Date('2026-12-13T12:00:00.000Z')
const later = new Date('2026-12-14T12:00:00.000Z')
const timestamp = now.toISOString()
const invalid = { status: 400, code: 'INVALID_REQUEST' }
const task = {
  goal: 'Explain row counts', domain: 'procedural',
  capstone: { task: 'Audit a query', criteria: ['Two visitors', 'Empty table'] },
  chapters: [{ title: 'Counts', kps: [
    { id: 'distinct', title: 'Distinct', prerequisites: ['nulls'], servesCriteria: ['c1'] },
    { id: 'nulls', title: 'Null values' },
  ] }],
}
const oldCourse = {
  version: 1, goal: 'Read a graph', capstoneTask: 'Compare two charts', acceptanceCriteria: ['Check scale'],
  learner: { preferOrder: 'example-first', purpose: 'Lab', timeBudget: '1h', knownConcepts: ['Area'] },
  chapters: [{ id: 'ch1', title: 'Length', kpIds: ['axes'] }], createdAt: timestamp,
}
const oldKp = {
  id: 'axes', title: 'Axes', kind: 'knowledge', phase: 'assess', mastery: 'expert', applicationTask: 'Find a scale',
  models: [{ id: 'one', concept: 'Scale', phase: 'describe', targetMap: {
    statement: { text: 'One unit', history: [{ text: 'First draft', at: timestamp }] }, annotation: 'Origin',
    examples: [{ input: 'cm', output: 'Length', polarity: 'pos' }],
  } }],
  facts: [{ id: 'f', prompt: 'Default', answer: 'Linear' }], createdAt: timestamp,
}

async function workspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-model-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  return cwd
}

test('v0.3 is projected read-only and modern edits preserve the original records', () => {
  const before = structuredClone([oldCourse, oldKp])
  assert.equal(normalizeCourse(null), null)
  const course = normalizeCourse(oldCourse)
  assert.equal(course.domain, 'mixed')
  assert.equal(course.resume, null)
  assert.deepEqual(course.learner, { background: '', style: '偏好先看具体范例再归纳', strengths: ['Area'], watchouts: [] })
  assert.deepEqual(course.capstone.criteria, [{ id: 'c1', text: 'Check scale', status: 'open', note: '', updatedAt: timestamp }])
  const cleared = mergeCourseForWrite(oldCourse, { ...course, capstone: null }, later.toISOString())
  assert.equal(normalizeCourse(cleared).capstone, null)
  assert.equal(cleared.capstoneTask, oldCourse.capstoneTask)
  assert.deepEqual(cleared.acceptanceCriteria, oldCourse.acceptanceCriteria)
  assert.equal(cleared.learner.timeBudget, '1h')
  assert.equal(cleared.learner.purpose, 'Lab')
  const kp = normalizeKp(oldKp)
  assert.equal(kp.status, 'fluent')
  assert.equal(kp.capability.peakLevel, 4)
  assert.equal(kp.capability.verified, true)
  assert.equal(kp.capability.lastIndependentAt, null)
  assert.deepEqual(kp.notebook, { intuition: '', entries: [] })
  assert.deepEqual(kp.legacyArchive.models[0], {
    id: 'one', heading: 'Scale', statement: 'One unit', annotation: 'Origin',
    history: oldKp.models[0].targetMap.statement.history, examples: oldKp.models[0].targetMap.examples,
  })
  kp.legacyArchive.models[0].history[0].text = 'Changed projection'
  const persisted = mergeKpForWrite(oldKp, { ...kp, models: [], facts: [], mastery: 'none', status: 'skipped' }, later.toISOString())
  assert.equal(persisted.skipped, true)
  assert.equal('legacyArchive' in persisted, false)
  for (const key of ['models', 'facts', 'kind', 'phase', 'mastery', 'applicationTask', 'createdAt']) {
    assert.deepEqual(persisted[key], oldKp[key])
  }
  assert.deepEqual([oldCourse, oldKp], before)
  assert.equal(normalizeKp({ ...oldKp, mastery: 'novice' }).status, 'exploring')
  assert.equal(normalizeKp({ mastery: 'proficient' }).capability.peakLevel, 3)
  assert.equal(normalizeKp({ independence: 6 }).capability.peakLevel, 4)
  assert.equal(normalizeKp({ independence: -8 }).capability.peakLevel, 0)
})

test('v2 reads never infer verification from a peak, a legacy field or a truthy malformed flag', () => {
  for (const verified of [false, undefined, 'false', 'true', 1, [], {}]) {
    const raw = { ...oldKp, independence: 4, capability: { lastLevel: 4, peakLevel: 3, verified, lastAt: 'bad', lastIndependentAt: 0 } }
    const kp = normalizeKp(raw)
    assert.equal(kp.capability.peakLevel, 4)
    assert.equal(kp.capability.lastAt, null)
    assert.equal(kp.capability.lastIndependentAt, null)
    assert.equal(kp.capability.verified, false)
    assert.equal(normalizeKp(mergeKpForWrite(raw, kp, timestamp)).capability.verified, false)
  }
  const evidence = Array.from({ length: 32 }, (_, i) => ({ id: String(i), kind: 'guided', level: 8 }))
  evidence[30].source = 'self_report'
  evidence[31].assistance = 'demo'
  const kp = normalizeKp({ evidence, capability: { peakLevel: 4, verified: false, activeDifficulty: 'x'.repeat(300) } })
  assert.equal(kp.evidence.length, 30)
  assert.equal(kp.evidence[0].id, '2')
  assert.equal(kp.evidence[0].assistance, 'hint')
  assert.equal(kp.evidence[0].recall, 'none')
  assert.equal(kp.evidence[0].dedupeKey, '')
  assert.deepEqual(kp.evidence.slice(-2).map((e) => e.level), [0, 0])
  assert.equal(kp.capability.activeDifficulty.length, LIMITS.activeDifficulty)
  assert.equal(kp.capability.verified, false)
})

test('verification requires independent success, a real interval and no recent assistance on recall', () => {
  const prev = { peakLevel: 2, lastLevel: 2, lastAt: timestamp, lastIndependentAt: timestamp, verified: false }
  const recall = { kind: 'recall', recall: 'good' }
  const result = (changes, event = recall, date = later) => assessEvidence({ ...prev, ...changes }, event, date)
  assert.throws(() => result({}, { kind: 'recall', recall: 'none' }), invalid)
  for (const lastIndependentAt of [null, undefined, '', 0, '0', 'bad', '2024-02-30T02:00:00Z', '2020']) {
    assert.equal(result({ lastIndependentAt }).verified, false)
  }
  assert.equal(result({}, recall, new Date(+later - 1)).verified, false)
  assert.deepEqual(result({}), { level: 3, independentSuccess: true, verified: true })
  for (const kind of ['recall', 'independent', 'transfer']) {
    assert.equal(result({ lastLevel: 1, lastAt: new Date(+later - 300_000).toISOString() }, { ...recall, kind }).verified, false)
    const failed = { kind, recall: 'forgot' }
    assert.deepEqual(result({}, failed), { level: 1, independentSuccess: false, verified: false })
    assert.equal(result({ verified: true }, failed).verified, true)
  }
  for (const event of [{ kind: 'transfer', source: 'self_report' }, { kind: 'guided', assistance: 'demo' }]) {
    assert.deepEqual(result({}, event), { level: 0, independentSuccess: false, verified: false })
  }
  assert.equal(result({}, { kind: 'transfer', assistance: 'partial' }).level, 1)
  assert.equal(result({}, { kind: 'transfer', recall: 'hard' }, now).level, 2)
  assert.equal(result({}, { kind: 'transfer' }, now).level, 3)
  assert.equal(result({}, { kind: 'transfer' }).level, 4)
  assert.equal(result({ peakLevel: 3 }).level, 4)
  assert.equal(result({ peakLevel: 3 }, { kind: 'recall', recall: 'hard' }).level, 3)
})

test('map and note revisions cover their respective editable data only', () => {
  assert.equal(canonicalHash({ z: 1, a: [{ y: 1, x: 2 }] }), canonicalHash({ a: [{ x: 2, y: 1 }], z: 1 }))
  const course = normalizeCourse(oldCourse)
  const points = [normalizeKp(oldKp), normalizeKp({ id: 'b', title: 'B' })]
  course.chapters[0].kpIds.push('b')
  const revision = mapRevision(course, points)
  assert.match(revision, /^[a-f0-9]{64}$/)
  const original = noteRevision(points[0])
  assert.equal(original, canonicalHash({ kpId: points[0].id, title: points[0].title, notebook: points[0].notebook }))
  points[0].capability.verified = false
  points[0].evidence.push({ summary: 'New observation' })
  course.resume = { kpId: 'b' }
  course.learner.style = 'Examples'
  assert.equal(original, noteRevision(points[0]))
  points[0].notebook.intuition = 'Mine'
  assert.notEqual(original, noteRevision(points[0]))
  assert.equal(revision, mapRevision(course, [...points].reverse()))
  const edited = noteRevision(points[0])
  points[0].statusSource = 'learner'
  assert.equal(edited, noteRevision(points[0]))
  assert.notEqual(revision, mapRevision(course, points))
  points[0].title = 'New title'
  assert.notEqual(edited, noteRevision(points[0]))
})

test('chapters require unique IDs and a DAG, current follows prerequisites and tolerates malformed older routes', () => {
  const { kpSpecs, kpIds } = validateChaptersDag(task.chapters)
  assert.deepEqual([...kpIds], ['distinct', 'nulls'])
  const course = { chapters: [{ kpIds: [...kpIds] }] }
  const points = [...kpSpecs.values()].map(normalizeKp)
  assert.equal(currentKp(course, points).id, 'nulls')
  points[1].status = 'skipped'
  assert.equal(currentKp(course, points).id, 'distinct')
  points[0].status = 'fluent'
  assert.equal(currentKp(course, points), null)
  assert.equal(currentKp(null, []), null)
  const cycle = [{ id: 'a', prerequisites: ['b'] }, { id: 'b', prerequisites: ['a'] }]
  assert.doesNotThrow(() => currentKp({ chapters: [{ kpIds: ['a', 'b'] }] }, cycle))
  for (const chapters of [
    [], [{ kps: [] }], [{ kps: [{ id: '../kp' }] }], [{ kps: cycle }], [{ kps: [cycle[0]] }],
    [{ kps: [{ id: 'a' }, { id: 'a' }] }], [{ id: 'same', kps: [{ id: 'a' }] }, { id: 'same', kps: [{ id: 'b' }] }],
    Array(51).fill({ kps: [{ id: 'a' }] }), [{ kps: Array.from({ length: 201 }, (_, i) => ({ id: String(i) })) }],
  ]) assert.throws(() => validateChaptersDag(chapters), invalid)
})

test('freshness ignores skipped or detached points, prefers the KP card, otherwise the earliest model card', () => {
  const course = { chapters: [{ kpIds: ['a', 'b', 'c', 'd'] }] }
  const points = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, status: id === 'd' ? 'skipped' : 'exploring' }))
  const card = (days) => ({ card: { due: new Date(+now + days * 86400000).toISOString(), lapses: 1 } })
  const reviews = { cards: { 'a/m': card(-2), a: card(4), 'b/m': card(0), 'b/n': card(1), c: card(3), d: card(-1), e: card(-1) } }
  const info = kpFreshnessMap(reviews, course, points, now)
  assert.equal(info.size, 3)
  assert.equal(info.get('a').freshness, 'fresh')
  assert.equal(info.get('b').freshness, 'due')
  assert.equal(info.get('b').dueAt, timestamp)
  assert.equal(info.get('b').card.lapses, 1)
  assert.equal(info.get('c').freshness, 'fading')
})

test('empty reads create no files, invalid graphs and a failed outer transaction never publish half a course', async (t) => {
  const cwd = await workspace(t)
  assert.equal(await readMapSnapshot(cwd), null)
  assert.equal(await computeLearnStats(cwd), null)
  await assert.rejects(readNoteSnapshot(cwd, 'missing'), { status: 404, code: 'NOT_FOUND' })
  await assert.rejects(saveMapSnapshot(cwd, { expected: 'detached', patch: { goal: 'Stale' } }), { status: 404, code: 'NOT_FOUND' })
  await assert.rejects(readNoteSnapshot(cwd, '../escape'), invalid)
  await assert.rejects(saveMapSnapshot(cwd, { patch: { ...task, chapters: [task.chapters[0], ...task.chapters] } }), invalid)
  await assert.rejects(saveMapSnapshot(cwd, { patch: { ...task, resources: [{ title: 'ref', url: 'javascript:evil()' }] } }), invalid)
  await assert.rejects(store.withWorkspaceWrite(cwd, async () => {
    const saved = await saveMapSnapshot(cwd, { patch: task }, now)
    assert.equal(saved.stats.current.id, 'nulls')
    await patchLearnerProfile(cwd, { style: 'x'.repeat(LIMITS.profileText + 1) }, now)
  }), invalid)
  assert.deepEqual(await readdir(cwd), [])
  await saveMapSnapshot(cwd, { patch: task }, now)
  assert.equal(await store.backend(cwd), 'sqlite')
  await assert.rejects(store.withWorkspaceRead(cwd, () => saveResumeSnapshot(cwd, null)), /read-only/)
  await assert.rejects(store.withWorkspaceWrite(cwd, async () => {
    await saveMapSnapshot(cwd, { patch: { goal: 'Uncommitted' } }, later)
    await saveResumeSnapshot(cwd, { kpId: 'unknown' }, later)
  }), invalid)
  assert.equal((await readMapSnapshot(cwd)).view.goal, task.goal)
})

test('profile and resume are isolated from map drafts, explicit clear works and artifacts stay relative', async (t) => {
  const cwd = await workspace(t)
  const original = await saveMapSnapshot(cwd, { patch: task }, now)
  const { resume } = await saveResumeSnapshot(cwd, { headline: 'Paused', artifacts: ['work/test.sql'] }, later)
  assert.equal(resume.kpId, 'nulls')
  assert.equal(resume.updatedAt, later.toISOString())
  await saveResumeSnapshot(cwd, { nextStep: 'Run query' }, later)
  await patchLearnerProfile(cwd, { watchouts: ['First', 'Second'], strengths: ['SQL'] }, now)
  const learner = await patchLearnerProfile(cwd, { style: 'Direct', addStrength: 'SQL', addWatchout: 'Third', removeWatchout: 'First' }, later)
  assert.deepEqual(learner, { background: '', style: 'Direct', strengths: ['SQL'], watchouts: ['Second', 'Third'] })
  const latest = await readMapSnapshot(cwd, now, { decisionsActive: true })
  assert.equal(latest.view.stats.decisionsActive, true)
  assert.deepEqual(latest.view.resume, { ...resume, nextStep: 'Run query' })
  assert.deepEqual(latest.view.stats.resume, latest.view.resume)
  assert.equal(original.revision, latest.revision)
  for (const patch of [{ learner: {} }, { resume: null }, { goal: 'x', resume: {} }, { kpStatus: { id: 'nulls', status: 'fluent', verified: true } }]) {
    await assert.rejects(saveMapSnapshot(cwd, { expected: latest.revision, patch }), invalid)
  }
  const changed = await saveMapSnapshot(cwd, { expected: original.revision, patch: { goal: 'Adjusted' } }, later)
  assert.deepEqual(changed.view.resume, latest.view.resume)
  assert.deepEqual(changed.view.learner, learner)
  for (const path of ['', '/tmp/file', 'C:/etc', '..', 'x/../a', 'x//y', 'x\\file', '.learn/learner.sqlite', 'a\u0000b', 'x'.repeat(241)]) {
    assert.throws(() => validateArtifactPath(path), invalid)
  }
  for (const artifacts of [['../outside'], Array(11).fill('sql/x')]) {
    await assert.rejects(saveResumeSnapshot(cwd, { kpId: 'nulls', artifacts }), invalid)
  }
  assert.deepEqual((await readMapSnapshot(cwd)).view.resume, latest.view.resume)
  assert.equal((await saveResumeSnapshot(cwd, null)).stats.resume, null)
  assert.equal((await readMapSnapshot(cwd)).revision, changed.revision)
})

test('combined edits can validate profile and resume before the first write', () => {
  const profile = applyLearnerPatch(null, { watchouts: Array.from({ length: 30 }, (_, i) => 'Issue ' + i) })
  const before = structuredClone(profile)
  assert.throws(() => applyLearnerPatch(profile, { addStrength: 'Valid', addWatchout: 'Too much' }), invalid)
  assert.deepEqual(profile, before)
  const value = applyLearnerPatch(profile, { removeWatchout: 'Issue 0', addWatchout: 'New' })
  assert.equal(value.watchouts.at(-1), 'New')
  assert.deepEqual(profile, before)
  const state = { kps: [{ id: 'axes' }], stats: { current: { id: 'axes' } }, resume: null }
  assert.throws(() => buildResume({ kpId: 'removed' }, state, timestamp), invalid)
  assert.throws(() => buildResume({ artifacts: ['elsewhere/../x'] }, state, timestamp), invalid)
  state.resume = buildResume({ headline: 'Continue', artifacts: ['work/figure.svg'] }, state, timestamp)
  const updated = buildResume({ nextStep: 'Another plot' }, state, later.toISOString())
  assert.equal(updated.kpId, 'axes')
  assert.equal(updated.headline, 'Continue')
  assert.equal(updated.updatedAt, later.toISOString())
  assert.equal(state.resume.nextStep, '')
  assert.equal(buildResume({ kpId: null }, state, timestamp), null)
})

test('skipping or detaching the bookmarked point hides the card, and restoring the route recovers it unchanged', async (t) => {
  const cwd = await workspace(t)
  await saveMapSnapshot(cwd, { patch: task }, now)
  const { resume } = await saveResumeSnapshot(cwd, { kpId: 'distinct', headline: 'Try two visitors', artifacts: ['work/query.sql'] }, now)
  const persisted = JSON.stringify((await store.requireCourse(cwd)).resume)
  const update = async (patch, expected) => {
    const saved = await saveMapSnapshot(cwd, { patch }, later)
    assert.deepEqual(saved.view.resume, expected)
    assert.deepEqual(saved.stats.resume, expected)
    assert.deepEqual((await readMapSnapshot(cwd)).view.resume, expected)
    assert.deepEqual((await computeLearnStats(cwd)).resume, expected)
    assert.equal(JSON.stringify((await store.requireCourse(cwd)).resume), persisted)
  }
  await update({ kpStatus: { id: 'distinct', status: 'skipped' } }, null)
  await update({ kpStatus: { id: 'distinct', status: 'exploring' } }, resume)
  await update({ chapters: [{ title: 'Counts', kps: [{ id: 'nulls', title: 'Null values' }] }] }, null)
  await update({ chapters: task.chapters }, resume)
  await store.writeJson(store.paths(cwd).course, { ...await store.requireCourse(cwd), resume: { ...resume, kpId: 'missing' } })
  assert.equal((await computeLearnStats(cwd)).resume, null)
  assert.equal((await readMapSnapshot(cwd)).view.resume, null)
})

test('resume projection bounds unsafe or oversized persisted input without rewriting it in an unrelated edit', async (t) => {
  const cwd = await workspace(t)
  await saveMapSnapshot(cwd, { patch: task }, now)
  const course = await store.requireCourse(cwd)
  course.chapters[0].extra = 'Retain chapter metadata'
  course.capstone.criteria[0].extra = 'Retain criterion metadata'
  delete course.capstone.criteria[0].updatedAt
  const resume = {
    kpId: 'nulls', headline: 'a'.repeat(200), openQuestion: 'x'.repeat(410), updatedAt: timestamp,
    artifacts: ['../outside', '.learn/learner.sqlite', ...Array.from({ length: 11 }, (_, i) => 'work/' + i)],
  }
  await store.writeJson(store.paths(cwd).course, { ...course, resume })
  const before = await readMapSnapshot(cwd)
  const projected = before.view.resume
  assert.equal(projected.headline.length, LIMITS.resumeHeadline)
  assert.equal(projected.openQuestion.length, LIMITS.resumeDetail)
  assert.equal(projected.artifacts.length, LIMITS.resumeArtifacts)
  assert.equal(projected.artifacts[0], 'work/0')
  await patchLearnerProfile(cwd, { addStrength: 'SQL' }, later)
  await saveMapSnapshot(cwd, { expected: before.revision, patch: { goal: 'Revised goal' } }, later)
  const persisted = await store.requireCourse(cwd)
  assert.deepEqual(persisted.resume, resume)
  assert.deepEqual(persisted.chapters, course.chapters)
  assert.equal(persisted.capstone.criteria[0].updatedAt, timestamp)
  assert.equal(persisted.capstone.criteria[0].extra, course.capstone.criteria[0].extra)
})

test('edits preserve review data, self-marking does not verify, skipped and detached records stay out of totals', async (t) => {
  const cwd = await workspace(t), paths = store.paths(cwd)
  const map = await saveMapSnapshot(cwd, { patch: task }, now)
  const note = await readNoteSnapshot(cwd, 'nulls')
  const raw = await store.requireKp(cwd, 'nulls')
  const capability = { ...raw.capability, peakLevel: 3, lastLevel: 1, verified: false, activeDifficulty: 'Edge case' }
  const evidence = [{ id: 'e1', kind: 'guided', source: 'tutor_observation', summary: 'Helped' }]
  await store.writeJson(paths.kp('nulls'), { ...raw, capability, evidence })
  await store.writeJson(paths.reviews, { cards: {
    nulls: { card: { due: timestamp } }, distinct: { card: { due: later.toISOString() } },
  } })
  const self = await saveMapSnapshot(cwd, {
    expected: map.revision, patch: { kpStatus: { id: 'nulls', status: 'fluent' } },
  }, now)
  assert.deepEqual(self.stats, {
    goal: task.goal, domain: task.domain, current: { id: 'distinct', title: 'Distinct', status: 'unread' },
    total: 2, explored: 1, mastered: 0, needsRefresh: 0, fluent: 1, selfMarkedFluent: 1, percent: 0, due: 1, fading: 1,
    skipped: 0, resume: null, decisionsActive: false,
    stage: { id: 'ch1', title: 'Counts', index: 1, totalChapters: 1, explored: 1, mastered: 0, total: 2 },
  })
  const saved = await saveNoteSnapshot(cwd, { kpId: 'nulls', expected: note.revision, intuition: 'Any phrasing' }, later)
  assert.equal(saved.view.statusSource, 'learner')
  assert.equal(saved.view.verified, false)
  assert.deepEqual(saved.view.capability, capability)
  const stored = await store.requireKp(cwd, 'nulls')
  assert.deepEqual(stored.evidence, evidence)
  await store.writeJson(paths.kp('nulls'), { ...stored, capability: { ...capability, verified: true } })
  const changed = await computeLearnStats(cwd, now)
  assert.equal(changed.mastered, 1)
  assert.equal(changed.selfMarkedFluent, 0)
  assert.equal(changed.percent, 50)
  const skip = await saveMapSnapshot(cwd, { expected: self.revision, patch: { kpStatus: { id: 'nulls', status: 'skipped' } } }, now)
  assert.equal(skip.stats.due, 0)
  assert.equal(skip.stats.skipped, 1)
  assert.equal(skip.stats.mastered, 0)
  assert.equal(skip.stats.total, 1)
  const trimmed = await saveMapSnapshot(cwd, { patch: {
    chapters: [{ title: 'Short', kps: [{ id: 'distinct', title: 'Distinct', prerequisites: [] }] }],
  } }, now)
  assert.equal(trimmed.stats.skipped, 0)
  const detached = await readNoteSnapshot(cwd, 'nulls')
  assert.equal(detached.detached, true)
  assert.equal(detached.view.kpId, 'nulls')
  assert.equal(detached.view.title, 'Null values')
  assert.equal(detached.view.intuition, 'Any phrasing')
  assert.equal(detached.revision, saved.revision)
  assert.equal((await readNoteSnapshot(cwd, 'distinct')).detached, undefined)
  const restored = await saveMapSnapshot(cwd, { patch: task }, now)
  assert.equal((await readNoteSnapshot(cwd, 'nulls')).detached, undefined)
  assert.equal(restored.stats.skipped, 1)
  assert.equal(restored.view.chapters[0].kps[1].verified, true)
  assert.deepEqual((await store.requireKp(cwd, 'nulls')).evidence, evidence)
})

test('a detached ID cannot assign old notes, grades and verification to a different subject', async (t) => {
  const cwd = await workspace(t), paths = store.paths(cwd)
  await saveMapSnapshot(cwd, { patch: task }, now)
  const original = await store.requireKp(cwd, 'nulls')
  const historical = {
    ...original, notebook: { intuition: 'Count non-null values', entries: [] },
    evidence: [{ id: 'attempt', level: 3, summary: 'SQL query' }],
    capability: { ...original.capability, peakLevel: 3, verified: true },
  }
  await store.writeJson(paths.kp('nulls'), historical)
  await store.writeJson(paths.reviews, { cards: { nulls: { card: { due: timestamp } } } })
  const chapters = (id, title, extra) => [{ title: 'New unit', kps: [{ id, title, ...extra }] }]
  const removed = await saveMapSnapshot(cwd, { patch: { chapters: chapters('distinct', 'Distinct', { prerequisites: [] }) } }, now)
  const restore = extra => saveMapSnapshot(cwd, { expected: removed.revision, patch: {
    goal: 'English grammar', chapters: chapters('nulls', 'Past tense', extra),
  } }, later)
  await assert.rejects(restore(), /detached point/)
  await assert.rejects(restore({ renameFrom: 'Null values' }), /detached point/)
  assert.equal((await readMapSnapshot(cwd)).revision, removed.revision)
  assert.deepEqual(await store.requireKp(cwd, 'nulls'), historical)
  const fresh = await saveMapSnapshot(cwd, { expected: removed.revision, patch: {
    goal: 'English grammar', chapters: chapters('tense', 'Past tense'),
  } }, later)
  assert.equal(fresh.stats.mastered, 0)
  assert.equal(fresh.stats.due, 0)
  assert.equal((await readNoteSnapshot(cwd, 'tense')).view.intuition, '')
  const tutorRestore = (restore, id = 'nulls', title = 'Null values') => saveMapSnapshot(cwd, {
    expected: fresh.revision, patch: { goal: task.goal, chapters: chapters(id, title, { restore }) },
  }, later, { statusSource: 'system' })
  await assert.rejects(tutorRestore(), /original title and restore: true/)
  await assert.rejects(tutorRestore(false), /detached point/)
  await assert.rejects(tutorRestore('true'), invalid)
  await assert.rejects(tutorRestore(true, 'nulls', 'Past tense'), /detached point/)
  await assert.rejects(tutorRestore(true, 'typo'), invalid)
  await assert.rejects(tutorRestore(true, 'tense', 'Past tense'), invalid)
  const restored = await tutorRestore(true)
  assert.equal(restored.stats.mastered, 1)
  assert.equal(restored.stats.due, 1)
  const point = await store.requireKp(cwd, 'nulls')
  assert.deepEqual(point.notebook, historical.notebook)
  assert.deepEqual(point.evidence, historical.evidence)
  assert.ok(!Object.hasOwn(point, 'restore'))
})

test('a tutor may rename an active point only by identifying the original title', async (t) => {
  const cwd = await workspace(t)
  const initial = await saveMapSnapshot(cwd, { patch: task }, now)
  const note = await readNoteSnapshot(cwd, 'nulls')
  await saveNoteSnapshot(cwd, { kpId: 'nulls', expected: note.revision, intuition: 'Ignore NULLs' }, now)
  const rename = renameFrom => {
    const chapters = structuredClone(task.chapters)
    Object.assign(chapters[0].kps[1], { title: 'SQL NULLs', renameFrom })
    return saveMapSnapshot(cwd, { expected: initial.revision, patch: { chapters } }, later, { statusSource: 'system' })
  }
  await assert.rejects(rename(), /renameFrom/)
  await assert.rejects(rename('Different topic'), invalid)
  await assert.rejects(rename(true), invalid)
  assert.equal((await readMapSnapshot(cwd)).revision, initial.revision)
  const renamed = await rename('Null values')
  assert.equal(renamed.view.chapters[0].kps[1].title, 'SQL NULLs')
  const point = await store.requireKp(cwd, 'nulls')
  assert.equal(point.notebook.intuition, 'Ignore NULLs')
  assert.ok(!Object.hasOwn(point, 'renameFrom'))
})

test('one competing draft commits and 409 returns the current snapshot including fields outside the revision', async (t) => {
  const cwd = await workspace(t)
  const map = await saveMapSnapshot(cwd, { patch: task }, now)
  const note = await readNoteSnapshot(cwd, 'nulls')
  const results = await Promise.allSettled(['Draft 1', 'Draft 2'].map((intuition) =>
    saveNoteSnapshot(cwd, { kpId: 'nulls', expected: note.revision, intuition }, now)))
  const winner = results.find((r) => r.status === 'fulfilled').value
  const conflict = results.find((r) => r.status === 'rejected').reason
  assert.equal(conflict.status, 409)
  assert.equal(conflict.code, 'REVISION_CONFLICT')
  assert.deepEqual(conflict.latest, winner)
  assert.deepEqual(await readNoteSnapshot(cwd, 'nulls'), winner)
  await saveResumeSnapshot(cwd, { kpId: 'nulls', headline: 'Recent' }, now)
  const changes = structuredClone(task.chapters)
  changes[0].kps[1].title = 'A new name'
  const saved = await saveMapSnapshot(cwd, { expected: map.revision, patch: { chapters: changes } }, later)
  await assert.rejects(saveMapSnapshot(cwd, { expected: map.revision, patch: { goal: 'Stale' } }, later), {
    status: 409, code: 'REVISION_CONFLICT', latest: { revision: saved.revision, view: saved.view },
  })
  const latest = await readNoteSnapshot(cwd, 'nulls')
  await assert.rejects(saveNoteSnapshot(cwd, { kpId: 'nulls', expected: winner.revision, intuition: 'Stale' }), {
    status: 409, code: 'REVISION_CONFLICT', latest,
  })
  assert.equal(latest.view.intuition, winner.view.intuition)
  assert.equal(latest.view.title, 'A new name')
})

test('incremental edits replace in place, preserve untouched entries and reject bad sources before writing', async (t) => {
  const cwd = await workspace(t)
  await saveMapSnapshot(cwd, { patch: task }, now)
  const kpId = 'distinct', source = 'https://example.invalid/notes'
  const note = await readNoteSnapshot(cwd, kpId)
  const first = await saveNoteSnapshot(cwd, {
    kpId, expected: note.revision, intuition: ' \nany text\n ',
    entries: [{ id: 'a', kind: 'aha', text: 'Old', source }, { id: 'b', kind: 'pitfall', text: 'Keep' }, { id: 'c', kind: 'work', text: 'Remove' }],
  }, now)
  const second = await saveNoteSnapshot(cwd, {
    kpId, expected: first.revision, removeEntryIds: ['c'],
    upsertEntries: [{ id: 'a', kind: 'work', text: 'Edited' }, { kind: 'aha', text: 'New' }],
  }, later)
  assert.equal(second.view.intuition, ' \nany text\n ')
  assert.deepEqual(second.view.entries[0], { ...first.view.entries[0], kind: 'work', text: 'Edited' })
  assert.deepEqual(second.view.entries[1], first.view.entries[1])
  assert.equal(second.view.entries.length, 3)
  assert.ok(second.view.entries[2].id)
  assert.equal(second.view.entries[2].at, later.toISOString())
  for (const patch of [
    { upsertEntries: [{ kind: 'aha', text: 'x', source: 'm-missing#1' }] },
    { upsertEntries: [{ kind: 'work', text: 'x', source: 'file:///etc/passwd' }] },
    { upsertEntries: [{ kind: 'work', text: 'x', source: '' }] },
    { upsertEntries: [{ id: 'a', kind: 'aha', text: 'x' }], removeEntryIds: ['a'] },
    { upsertEntries: [{ kind: 'bad', text: 'x' }] }, { entries: [], removeEntryIds: ['a'] },
    { intuition: 'x'.repeat(LIMITS.intuition + 1) }, { evidence: [] },
  ]) await assert.rejects(saveNoteSnapshot(cwd, { kpId, expected: second.revision, ...patch }), invalid)
  assert.deepEqual(await readNoteSnapshot(cwd, kpId), second)
  const updated = await saveNoteSnapshot(cwd, {
    kpId, expected: second.revision, upsertEntries: [{ id: 'a', kind: 'work', text: 'Edited', source: '' }],
  }, later)
  assert.equal('source' in updated.view.entries[0], false)
})

test('both limits count UTF-8 bytes of merged data, reject oversize edits atomically and accept the exact boundary', async (t) => {
  const cwd = await workspace(t)
  const resources = Array.from({ length: 50 }, (_, i) => ({
    title: 'Reading', url: 'https://example.invalid/' + i, note: '图'.repeat(1180),
  }))
  const tooLarge = { patch: { ...task, resources } }
  assert.ok(Buffer.byteLength(JSON.stringify(tooLarge)) < 256_000)
  let excess
  await assert.rejects(saveMapSnapshot(cwd, tooLarge, now), (e) => {
    assert.equal(e.status, 413)
    assert.equal(e.code, 'MAP_LIMIT_EXCEEDED')
    assert.equal(e.maxBytes, 180_000)
    excess = e.actualBytes - e.maxBytes
    return excess > 0
  })
  assert.deepEqual(await readdir(cwd), [])
  resources[0].note = 'x'.repeat(Buffer.byteLength(resources[0].note) - excess)
  const map = await saveMapSnapshot(cwd, { patch: { ...task, resources } }, now)
  await assert.rejects(saveMapSnapshot(cwd, { expected: map.revision, patch: { goal: task.goal + 'a' } }, now), {
    status: 413, code: 'MAP_LIMIT_EXCEEDED', maxBytes: 180_000, actualBytes: 180_001,
  })
  assert.equal((await readMapSnapshot(cwd)).revision, map.revision)
  const kpId = 'nulls'
  const note = await readNoteSnapshot(cwd, kpId)
  const entries = Array.from({ length: 39 }, (_, i) => ({ id: 'e' + i, kind: 'work', text: '测'.repeat(1500), at: timestamp }))
  const padding = 180_000 - Buffer.byteLength(JSON.stringify({ intuition: '', entries }))
  assert.ok(padding > 0 && padding < LIMITS.intuition)
  const intuition = 'a'.repeat(padding)
  const full = await saveNoteSnapshot(cwd, { kpId, expected: note.revision, entries, intuition }, now)
  await assert.rejects(saveNoteSnapshot(cwd, { kpId, expected: full.revision, intuition: intuition + '界' }, later), {
    status: 413, code: 'NOTE_LIMIT_EXCEEDED', maxBytes: 180_000, actualBytes: 180_003,
  })
  assert.deepEqual(await readNoteSnapshot(cwd, kpId), full)
})

test('explicit migration preserves original JSON and keeps archives out of saved KPs', async (t) => {
  const cwd = await workspace(t), paths = store.paths(cwd)
  await mkdir(paths.kpDir, { recursive: true })
  await writeFile(paths.course, JSON.stringify(oldCourse))
  await writeFile(paths.kp('axes'), JSON.stringify(oldKp))
  await assert.rejects(readMapSnapshot(cwd), /explicit migration/)
  await migrateStore(cwd, { apply: true })
  const map = await readMapSnapshot(cwd)
  const note = await readNoteSnapshot(cwd, 'axes')
  assert.equal(map.view.stats.mastered, 1)
  assert.equal(note.view.legacyArchive.models[0].statement, 'One unit')
  assert.equal(await readFile(paths.course, 'utf8'), JSON.stringify(oldCourse))
  assert.equal(await readFile(paths.kp('axes'), 'utf8'), JSON.stringify(oldKp))
  await saveResumeSnapshot(cwd, { kpId: 'axes', headline: 'Resume' }, later)
  await patchLearnerProfile(cwd, { addStrength: 'Plot' }, later)
  const saved = await saveMapSnapshot(cwd, { expected: map.revision, patch: { capstone: null } }, later)
  assert.equal(saved.view.capstone, null)
  await saveNoteSnapshot(cwd, { kpId: 'axes', expected: note.revision, intuition: 'Mine' }, later)
  const raw = await store.requireKp(cwd, 'axes')
  assert.equal(await readFile(paths.kp('axes'), 'utf8'), JSON.stringify(oldKp))
  assert.deepEqual(raw.models, oldKp.models)
  assert.deepEqual(raw.facts, oldKp.facts)
  assert.equal(raw.mastery, 'expert')
  assert.equal(raw.capability.verified, true)
  assert.equal(raw.notebook.intuition, 'Mine')
  assert.equal('legacyArchive' in raw, false)
  assert.equal((await store.requireCourse(cwd)).learner.purpose, 'Lab')
  assert.equal((await store.requireCourse(cwd)).capstoneTask, oldCourse.capstoneTask)
  assert.equal(await store.backend(cwd), 'sqlite')
})

test('linked learner files fail closed on map, note, profile, resume and export paths', async (t) => {
  for (const makeLink of [symlink, link]) {
    const cwd = await workspace(t), paths = store.paths(cwd)
    const file = join(cwd, 'outside')
    await mkdir(paths.kpDir, { recursive: true })
    await writeFile(paths.course, JSON.stringify(oldCourse))
    await writeFile(file, JSON.stringify(oldKp))
    await makeLink(file, paths.kp('axes'))
    for (const call of [
      () => readMapSnapshot(cwd), () => saveMapSnapshot(cwd, { patch: { goal: 'x' } }), () => readNoteSnapshot(cwd, 'axes'),
      () => saveNoteSnapshot(cwd, { kpId: 'axes', expected: 'old', intuition: 'Modified' }),
      () => exportNoteMarkdown(cwd), () => computeLearnStats(cwd), () => saveResumeSnapshot(cwd, null),
      () => patchLearnerProfile(cwd, { style: 'x' }),
    ]) await assert.rejects(call(), /unlinked/)
    assert.equal(await readFile(file, 'utf8'), JSON.stringify(oldKp))
    assert.equal(await readFile(paths.course, 'utf8'), JSON.stringify(oldCourse))
  }
})

test('Markdown includes historical answers, evidence and full notes while escaping injected markup in every section', async (t) => {
  const cwd = await workspace(t), paths = store.paths(cwd)
  const hostile = '![x](https://example.invalid)\n# injected\n<script>bad</script>'
  const kp = structuredClone(oldKp)
  kp.facts[0].answer += hostile
  kp.models[0].targetMap.annotation += hostile
  kp.models[0].targetMap.statement.history[0].text += hostile
  kp.models[0].targetMap.examples[0].output += hostile
  kp.evidence = [{ kind: 'transfer', summary: 'Observed' + hostile }]
  kp.notebook = { intuition: 'Draft' + hostile, entries: [{ id: 'n', kind: 'work', text: 'Notebook' + hostile }] }
  await store.withWorkspaceWrite(cwd, async () => {
    await store.writeJson(paths.course, { ...oldCourse, goal: 'Course' + hostile })
    await store.writeJson(paths.kp(kp.id), { ...kp, title: 'Axes' + hostile })
  })
  const single = await exportNoteMarkdown(cwd, 'axes'), all = await exportNoteMarkdown(cwd)
  assert.equal(single.scope, 'kp')
  assert.equal(single.filename, 'axes.md')
  assert.equal(all.scope, 'course')
  assert.equal(all.filename, 'learn-notes.md')
  for (const { markdown } of [single, all]) {
    assert.doesNotMatch(markdown, /!\[x\]|^# injected|<script>/m)
    for (const word of ['Linear', 'Origin', 'First draft', 'Length', 'Observed', 'Draft', 'Notebook', 'Axes', 'One unit']) {
      assert.ok(markdown.includes(word))
    }
  }
  await assert.rejects(exportNoteMarkdown(cwd, '../axes'), invalid)
})

test('kpNeedsRefresh flags verified KPs after recall failure without clearing verified and updates stats counters', async (t) => {
  assert.equal(kpNeedsRefresh(null), false)
  assert.equal(kpNeedsRefresh({ capability: { verified: false, lastKind: 'recall', lastLevel: 1 } }), false)
  assert.equal(kpNeedsRefresh({ capability: { verified: true, lastKind: 'guided', lastLevel: 1 } }), false)
  assert.equal(kpNeedsRefresh({ capability: { verified: true, lastKind: 'recall', lastLevel: 1 } }), true)
  assert.equal(kpNeedsRefresh({ capability: { verified: true, lastKind: 'recall', lastLevel: 3 } }), false)
  assert.equal(kpNeedsRefresh({ capability: { verified: true, lastKind: 'independent', lastLevel: 3 } }), false)

  const cwd = await workspace(t), paths = store.paths(cwd)
  await saveMapSnapshot(cwd, { patch: task }, now)
  const raw = await store.requireKp(cwd, 'nulls')

  await store.writeJson(paths.kp('nulls'), {
    ...raw,
    status: 'fluent',
    capability: { ...raw.capability, verified: true, peakLevel: 3, lastLevel: 1, lastKind: 'guided' },
  })
  assert.equal((await computeLearnStats(cwd, now)).needsRefresh, 0)
  assert.equal((await readNoteSnapshot(cwd, 'nulls')).view.needsRefresh, false)

  await store.writeJson(paths.kp('nulls'), {
    ...raw,
    status: 'fluent',
    capability: { ...raw.capability, verified: true, peakLevel: 3, lastLevel: 1, lastKind: 'recall' },
  })
  const staleStats = await computeLearnStats(cwd, now)
  assert.equal(staleStats.explored, 1)
  assert.equal(staleStats.mastered, 1)
  assert.equal(staleStats.needsRefresh, 1)
  assert.equal(staleStats.stage.explored, 1)
  const staleMap = await readMapSnapshot(cwd, now)
  assert.equal(staleMap.view.chapters[0].kps.find(k => k.id === 'nulls').needsRefresh, true)
  assert.equal(staleMap.view.chapters[0].kps.find(k => k.id === 'distinct').needsRefresh, false)
  const staleNote = await readNoteSnapshot(cwd, 'nulls')
  assert.equal(staleNote.view.verified, true)
  assert.equal(staleNote.view.needsRefresh, true)

  await store.writeJson(paths.kp('nulls'), {
    ...raw,
    status: 'fluent',
    capability: { ...raw.capability, verified: true, peakLevel: 3, lastLevel: 3, lastKind: 'independent' },
  })
  const recoveredStats = await computeLearnStats(cwd, later)
  assert.equal(recoveredStats.mastered, 1)
  assert.equal(recoveredStats.needsRefresh, 0)
  assert.equal((await readNoteSnapshot(cwd, 'nulls')).view.needsRefresh, false)
})
