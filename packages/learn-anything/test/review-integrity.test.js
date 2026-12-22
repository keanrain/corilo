import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { withDecisionConfig } from '../src/host/gemini-service.js'
import { migrateStore } from '../src/host/migrate.js'
import { canonicalHash, readMapSnapshot, readNoteSnapshot, saveMapSnapshot, saveNoteSnapshot } from '../src/host/model.js'
import { inspectSqlite, sqliteIdentity } from '../src/host/sqlite-store.js'
import * as store from '../src/host/store.js'
import { learnReview } from '../src/host/tools.js'

const plan = {
  goal: 'SQL', capstone: { task: 'Sales report', criteria: ['Handle empty results'] },
  chapters: [{ title: 'Queries', kps: [{ id: 'count', title: 'Count visitors', servesCriteria: ['c1'] }] }],
}
const solved = { action: 'record', kpId: 'count', kind: 'transfer', summary: 'Counted distinct buyers', requestId: 'new-task' }
const conflict = { status: 409, code: 'REVISION_CONFLICT' }
const reply = (noul = 0) => ({ answers: { only_echoed_hint: { noul }, lacks_independent_evidence: { noul: 0 } } })

async function fixture(t, legacy = false) {
  const cwd = await mkdtemp(join(tmpdir(), 'review-integrity-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  let time = Date.parse('2026-12-01T08:00:00Z')
  const env = { cwd, sessionId: 's1', now: () => new Date(time), recentDialogue: () => 'Learner: I counted the buyers.' }
  const paths = store.paths(cwd)
  if (!legacy) await saveMapSnapshot(cwd, { patch: plan }, env.now())
  return {
    cwd, paths, advance: ms => { time += ms },
    record: (input = {}) => learnReview.execute({ ...solved, ...input }, env),
    point: () => store.requireKp(cwd, 'count'),
    reviews: () => store.readJson(paths.reviews, null),
    revision: () => sqliteIdentity(paths.database).revision,
    async editMap(patch) {
      const { revision } = await readMapSnapshot(cwd)
      await saveMapSnapshot(cwd, { expected: revision, patch }, env.now())
    },
    async editNote(intuition) {
      const { revision } = await readNoteSnapshot(cwd, 'count')
      await saveNoteSnapshot(cwd, { kpId: 'count', expected: revision, intuition }, env.now())
    },
  }
}

test('a delayed decision cannot verify a renamed or redefined point, even with the same ID', async t => {
  const { editMap, record, point, reviews, revision } = await fixture(t)
  for (const patch of [
    { chapters: [{ title: 'Queries', kps: [{ id: 'count', title: 'Running average' }] }] },
    { capstone: { task: 'Sales report', criteria: [{ id: 'c1', text: 'Handle missing prices' }] } },
  ]) {
    const before = revision()
    const service = { async decide() { await editMap(patch); return reply() } }
    await assert.rejects(withDecisionConfig({ enabled: true, service }, () => record()), conflict)
    assert.equal(revision(), before + 1, 'only the concurrent map edit was committed')
    assert.deepEqual((await point()).evidence, [])
    assert.equal(await reviews(), null)
  }
})

test('a delayed transfer cannot overwrite a new self-assessment, but a fresh transfer can verify it', async t => {
  const { editMap, record, point, reviews, revision } = await fixture(t)
  async function changeDuringDecision(status) {
    const before = revision()
    const service = { async decide() {
      await editMap({ kpStatus: { id: 'count', status } })
      return reply()
    } }
    await assert.rejects(withDecisionConfig({ enabled: true, service }, () => record()), conflict)
    assert.equal(revision(), before + 1)
    const kp = await point()
    assert.equal(kp.status, status)
    assert.equal(kp.statusSource, 'learner')
    assert.equal(kp.capability.verified, false)
    assert.equal(await reviews(), null)
  }
  await changeDuringDecision('exploring')
  await changeDuringDecision('unread')
  await record({ kind: 'guided', requestId: 'hint', summary: 'Used a hint' })
  assert.equal((await point()).status, 'exploring')
  assert.equal((await point()).statusSource, 'system')
  await changeDuringDecision('exploring') // Only the source changes this time.

  const results = await Promise.all([record(), record()])
  assert.equal(results.filter(r => r.idempotent).length, 1)
  const kp = await point()
  assert.equal(kp.status, 'fluent')
  assert.equal(kp.statusSource, 'system')
  assert.equal(kp.capability.verified, true)
  assert.equal(kp.evidence.length, 2)
  assert.equal((await reviews()).cards.count.card.reps, 1)
})

test('changed intuition gets one fresh decision outside the queue and stale evidence never commits', async t => {
  const { editNote, record, point, reviews } = await fixture(t)
  const seen = []
  const service = { async decide({ input }) {
    seen.push(JSON.parse(input).intuition)
    if (seen.length === 1) await editNote('Tutor supplied the query')
    return reply(seen.length === 1 ? 0 : 1)
  } }
  await withDecisionConfig({ enabled: true, service }, () => record())
  assert.deepEqual(seen, ['', 'Tutor supplied the query'])
  assert.equal((await point()).capability.verified, false)
  assert.equal((await point()).evidence[0].assistance, 'hint')
  assert.equal(await reviews(), null)

  let attempts = 0
  const unstable = { async decide() { await editNote('changed ' + ++attempts); return reply() } }
  await assert.rejects(withDecisionConfig({ enabled: true, service: unstable }, () =>
    record({ requestId: 'next', summary: 'Another transfer' })), conflict)
  assert.equal(attempts, 2)
  assert.equal((await point()).evidence.length, 1)
  assert.equal(await reviews(), null)
})

test('stable request and five-minute fingerprint survive eviction of both the failed recall and demo', async t => {
  const { advance, record, editNote, point, reviews, revision } = await fixture(t)
  const miss = { kind: 'recall', assistance: 'demo', recall: 'forgot', summary: 'Could not recall the rule', requestId: 'miss' }
  await record(miss)
  for (let i = 0; i < 31; i++) {
    await record({ kind: 'guided', requestId: 'support-' + i, summary: 'Clue ' + i })
  }
  await editNote('COUNT skips NULL')
  const saved = await point()
  assert.equal(saved.evidence.length, 30)
  assert.ok(saved.evidence.every(e => e.summary !== miss.summary))
  assert.ok(!JSON.stringify(saved.reviewReceipts).includes(miss.summary))
  const before = revision()
  advance(299_999)
  for (const assistance of ['demo', 'none']) {
    assert.equal((await record({ ...miss, assistance, requestId: undefined })).idempotent, true)
  }
  advance(1)
  assert.equal((await record({ ...miss, summary: 'Reworded retry' })).idempotent, true)
  assert.equal(revision(), before)
  assert.equal((await reviews()).cards.count.card.reps, 1)
  await record({ ...miss, requestId: 'another-try' })
  assert.equal((await reviews()).cards.count.card.reps, 2, 'the fingerprint expires at five minutes')
  assert.deepEqual((await point()).reviewReceipts.fingerprints, [])
})

test('a prior standalone miss falling off the evidence list still prevents a second Again when a demo follows', async t => {
  const { record, point, reviews } = await fixture(t)
  const miss = { kind: 'recall', recall: 'forgot', summary: 'Forgot NULL', requestId: 'once' }
  await record(miss)
  for (let i = 0; i < 30; i++) await record({ kind: 'guided', summary: 'Hint ' + i, requestId: undefined })
  await record({ ...miss, assistance: 'demo', requestId: 'demo' })
  assert.equal((await point()).evidence.at(-1).assistance, 'demo')
  assert.equal((await reviews()).cards.count.card.reps, 1)
})

test('a full retry history keeps new receipts and a linked model card advances only once', async t => {
  const { paths, record, point, reviews, revision } = await fixture(t)
  await record({ kind: 'independent' })
  const linked = { ...(await reviews()).cards.count, modelId: 'legacy' }
  await store.writeJson(paths.reviews, { version: 1, cards: { 'count/legacy': linked } })
  const kp = await point()
  const ids = Array.from({ length: 256 }, (_, i) => canonicalHash('old-' + i))
  kp.reviewReceipts = { ids, fingerprints: ids.map(id => [id, Date.parse(kp.evidence[0].at)]) }
  await store.writeJson(paths.kp('count'), kp)

  const recall = { kind: 'recall', recall: 'good', requestId: 'once', summary: 'Counted the rows again' }
  await record(recall)
  for (let i = 0; i < 31; i++) await record({ kind: 'independent', summary: 'Example ' + i, requestId: undefined })
  const { evidence, reviewReceipts } = await point()
  assert.ok(evidence.every(e => e.requestId !== recall.requestId))
  assert.equal(reviewReceipts.ids.length, 256)
  assert.equal(reviewReceipts.fingerprints.length, 256)
  const before = revision()
  assert.equal((await record({ ...recall, requestId: undefined })).idempotent, true)
  assert.equal((await record({ ...recall, summary: 'Retry' })).idempotent, true)
  assert.equal(revision(), before)
  const { cards } = await reviews()
  assert.equal(cards.count.card.reps, 2)
  assert.deepEqual(cards['count/legacy'], linked)
})

test('JSON requires explicit migration, then a failed SQLite commit rolls back the entire review before retry', async t => {
  const { cwd, paths, record, point, reviews } = await fixture(t, true)
  await mkdir(paths.kpDir, { recursive: true })
  const original = JSON.stringify({ id: 'count', title: 'Count visitors' })
  await writeFile(paths.kp('count'), original)
  await writeFile(paths.course, JSON.stringify({ goal: 'SQL', chapters: [{ title: 'Queries', kpIds: ['count'] }] }))
  await assert.rejects(record(), { code: 'MIGRATION_REQUIRED' })
  assert.deepEqual((await readdir(paths.root)).sort(), ['course.json', 'kp'])
  await migrateStore(cwd, { apply: true })
  const before = inspectSqlite(paths.database)
  // Inject a real SQL error after all document writes but before COMMIT in
  // this disposable test database, without replacing any storage methods.
  using db = new DatabaseSync(paths.database)
  db.exec("CREATE TRIGGER fail_review BEFORE UPDATE ON metadata BEGIN SELECT RAISE(ABORT, 'synthetic interruption'); END")
  const attempt = () => record({ watchout: 'Empty groups' })
  await assert.rejects(attempt(), /synthetic interruption/)
  assert.deepEqual(inspectSqlite(paths.database), before)
  db.exec('DROP TRIGGER fail_review')
  const results = await Promise.all([attempt(), attempt(), attempt()])
  assert.equal(results.filter(r => r.idempotent).length, 2)
  assert.equal(results.filter(r => r.ensureReminder).length, 0)
  assert.equal((await reviews()).cards.count.card.reps, 1)
  assert.equal((await point()).evidence.length, 1)
  assert.deepEqual((await store.requireCourse(cwd)).learner.watchouts, ['Empty groups'])
  assert.equal(await readFile(paths.kp('count'), 'utf8'), original)
})
