import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { migrateStore } from '../src/host/migrate.js'
import { readMapSnapshot } from '../src/host/model.js'
import * as store from '../src/host/store.js'
import { createSqliteSnapshot, inspectSqlite, sqliteIdentity } from '../src/host/sqlite-store.js'
import { learnMap, learnNote, learnReview } from '../src/host/tools.js'
import { withDecisionConfig } from '../src/host/gemini-service.js'

// Synthetic snapshot produced with v0.3 tools at 23ba40b. The same payload
// exercises the selected SQLite v1 database and an explicitly migrated JSON directory.
const at = '2026-11-16T02:00:00.000Z'
const question = '两次访问都缺少 ID。COUNT(id) 是多少？'
const verificationId = 'v-mxm00cex91f1'
const dates = { createdAt: at, updatedAt: at }
const course = {
  version: 1, goal: '读懂 SQL', capstoneTask: '核对报表', acceptanceCriteria: ['识别空值'], status: 'active',
  learner: { preferOrder: 'example-first', timeBudget: '半小时', knownConcepts: ['聚合'] },
  chapters: [{ id: 'ch1', title: '聚合', kpIds: ['count', 'null'] }], resources: [], ...dates,
}
const count = {
  id: 'count', title: 'COUNT', kind: 'knowledge', applicationTask: '统计访问量',
  phase: 'mastered', mastery: 'proficient', facts: [], prerequisites: [], sources: [], ...dates,
  models: [{
    id: 'map', phase: 'mastered', mastery: 'proficient', type: 'associative', input: '访问', output: '计数', reference: '只统计非空值',
    targetMap: {
      statement: { text: '空值不会计入非空值总数', source: 'user', verified: true, history: [], at },
      examples: [{ id: 'map-e1', tag: 'v', input: question, output: '0', origin: 'verification', checked: true, sources: [], verificationId, at }],
    },
  }],
}
const fact = {
  id: 'null', title: 'NULL', kind: 'information', phase: 'memorize', mastery: 'none', prerequisites: [], sources: [], ...dates,
  models: [], facts: [{ id: 'f1', prompt: '空值如何表示？', answer: 'NULL' }],
}
const card = {
  due: '2026-11-24T02:00:00.000Z', stability: 8.2956, difficulty: 1, elapsed_days: 0, scheduled_days: 8,
  reps: 1, lapses: 0, learning_steps: 0, state: 2, last_review: at,
}
const reviews = { version: 1, cards: { 'count/map': { kpId: 'count', modelId: 'map', card } } }
const verification = {
  id: verificationId, kpId: 'count', modelId: 'map', question, questionType: 'scenario', answer: '0', verdict: 'correct',
  sources: [], hintsUsed: 0, explainedRule: true, novel: true, difficulty: 2, confidence: 'sure', feedback: '空值不计数', at,
  evidence: { version: 1, sessionId: 'legacy', questionSeq: 1, messageSeq: 2, examinerDigest: 'a'.repeat(64) },
}

async function fixture(t, backend = 'sqlite') {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-sqlite-tools-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const p = store.paths(cwd)
  await mkdir(p.root)
  if (backend === 'sqlite') {
    const created = createSqliteSnapshot(p.database, {
      documents: { course, 'kp/count': count, 'kp/null': fact, reviews }, verifications: [verification], diagnoses: [],
    })
    await store.ensureSqliteIdentity(cwd, created.instanceId)
  } else {
    await mkdir(p.kpDir)
    for (const [file, data] of [[p.course, course], [p.kp('count'), count], [p.kp('null'), fact], [p.reviews, reviews], [p.verifications, verification]]) {
      await writeFile(file, JSON.stringify(data) + '\n')
    }
    await migrateStore(cwd, { apply: true })
  }
  return { cwd, now: () => new Date('2026-12-02T02:00:00Z') }
}

for (const backend of ['sqlite', 'migrated']) {
  test(`v0.3 ${backend} read projection is non-mutating and edits preserve the original evidence and card`, async t => {
    const env = await fixture(t, backend)
    const { cwd } = env
    const p = store.paths(cwd)
    const before = sqliteIdentity(p.database)
    const { text, stats } = await learnMap.execute({ action: 'read' }, env)
    assert.match(text, /核对报表/)
    assert.equal(stats.mastered, 1)
    assert.equal(stats.due, 1)
    assert.equal(stats.total, 2)
    assert.match((await learnReview.execute({ action: 'due' }, env)).text, /COUNT.*16 天前/)
    assert.match((await learnNote.execute({ action: 'read', kpId: 'count' }, env)).text, /空值不会计入/)
    assert.match((await learnNote.execute({ action: 'read', kpId: 'null' }, env)).text, /空值如何表示？/)
    assert.deepEqual(await store.requireCourse(cwd), course)
    assert.deepEqual(await store.requireKp(cwd, 'count'), count)
    assert.deepEqual(sqliteIdentity(p.database), before)

    const chapters = [{ title: '统计', kps: [{ id: 'count', title: '计数', renameFrom: 'COUNT' }, { id: 'null', title: '空值', renameFrom: 'NULL' }] }]
    await learnMap.execute({ action: 'save', expected: (await readMapSnapshot(env.cwd)).revision, goal: course.goal, chapters }, env)
    await learnNote.execute({ action: 'save', kpId: 'count', intuition: '只数非空' }, env)
    await learnNote.execute({ action: 'save', kpId: 'null', addEntries: [{ kind: 'aha', text: 'NULL 不等于 0' }] }, env)
    const first = await learnReview.execute({ action: 'record', kpId: 'count', kind: 'independent', summary: '写出 COUNT' }, env)
    assert.equal(first.ensureReminder, undefined)
    assert.deepEqual(await store.readJson(p.reviews), reviews, 'an existing composite card prevents a second baseline')
    const next = await learnReview.execute({ action: 'record', kpId: 'count', kind: 'recall', recall: 'forgot', summary: '忘记了 NULL' }, env)
    assert.equal(next.stats.mastered, 1, 'previous verification survives a lapse')
    assert.equal(next.stats.due, 0, 'new KP card takes priority over the historical due card')
    const cards = (await store.readJson(p.reviews)).cards
    assert.deepEqual(cards['count/map'], reviews.cards['count/map'])
    assert.equal(cards.count.card.reps, 2)
    assert.equal(cards.count.card.lapses, 1)
    const kp = await store.requireKp(cwd, 'count')
    for (const key of ['models', 'facts', 'phase', 'kind', 'mastery', 'applicationTask', 'createdAt']) assert.deepEqual(kp[key], count[key])
    assert.equal(Object.hasOwn(kp, 'legacyArchive'), false)
    assert.equal(kp.capability.verified, true)
    assert.equal(kp.notebook.intuition, '只数非空')
    assert.deepEqual((await store.requireKp(cwd, 'null')).facts, fact.facts)
    const updated = await store.requireCourse(cwd)
    assert.equal(updated.learner.timeBudget, '半小时')
    assert.deepEqual(updated.learner.strengths, ['聚合'])
    assert.equal(updated.capstoneTask, course.capstoneTask)
    assert.deepEqual(updated.acceptanceCriteria, course.acceptanceCriteria)
    assert.deepEqual(await store.readJsonl(p.verifications), [verification])
    const exported = await learnNote.execute({ action: 'export' }, env)
    for (const s of ['只数非空', '空值不会计入', '两次访问都缺少 ID', '空值如何表示？']) assert.ok(exported.text.includes(s))
    assert.equal(await store.backend(cwd), 'sqlite')
    assert.equal(sqliteIdentity(p.database).version, 1)
    assert.equal(sqliteIdentity(p.database).instanceId, before.instanceId)
    assert.equal(inspectSqlite(p.database).integrity, 'ok')
    if (backend === 'sqlite') {
      for (const path of [p.course, p.kpDir, p.reviews, p.verifications]) await assert.rejects(access(path), { code: 'ENOENT' })
    } else assert.deepEqual(JSON.parse(await readFile(p.course, 'utf8')), course)
  })
}

test('a failed transaction rolls back watchout, evidence, status and FSRS together, and a retry commits once', async t => {
  const env = await fixture(t)
  const p = store.paths(env.cwd)
  const before = inspectSqlite(p.database)
  const record = {
    action: 'record', kpId: 'null', kind: 'transfer', source: 'learner_action', summary: '新报表处理空值',
    watchout: '类型转换', requestId: 'retry-1',
  }
  await assert.rejects(store.withWorkspaceWrite(env.cwd, async () => {
    await learnReview.execute(record, env)
    assert.equal((await store.requireKp(env.cwd, 'null')).capability.verified, true)
    assert.ok((await store.readJson(p.reviews)).cards.null)
    assert.deepEqual((await store.requireCourse(env.cwd)).learner.watchouts, ['类型转换'])
    throw new Error('interrupted before commit')
  }), /interrupted/)
  assert.deepEqual(inspectSqlite(p.database), before)
  await learnReview.execute(record, env)
  assert.equal((await learnReview.execute(record, env)).idempotent, true)
  assert.equal(sqliteIdentity(p.database).revision, before.revision + 1)
  assert.equal((await store.requireKp(env.cwd, 'null')).evidence.length, 1)
})

test('invalid compound map changes leave migrated SQLite and source files untouched', async t => {
  const env = await fixture(t, 'migrated')
  const p = store.paths(env.cwd)
  const files = [p.course, p.kp('count'), p.kp('null'), p.reviews, p.verifications]
  const bytes = () => Promise.all(files.map(path => readFile(path)))
  const initial = await bytes(), revision = sqliteIdentity(p.database).revision
  const updates = [
    {
      action: 'save', goal: 'New', learner: { watchouts: ['x'.repeat(201)] },
      chapters: [{ title: 'New chapter', kps: [{ id: 'count', title: 'Changed' }] }],
    },
    { action: 'update', kpId: 'count', status: 'skipped', resume: { kpId: 'missing' } },
    { action: 'update', kpId: 'count', status: 'skipped', resume: { kpId: 'count', artifacts: ['../file'] } },
    { action: 'update', criterion: { id: 'c1', status: 'met' }, learnerPatch: { style: 'x'.repeat(501) } },
  ]
  for (const args of updates) {
    await assert.rejects(learnMap.execute({ ...args, expected: (await readMapSnapshot(env.cwd)).revision }, env), { status: 400, code: 'INVALID_REQUEST' })
    assert.deepEqual(await bytes(), initial)
    assert.equal(sqliteIdentity(p.database).revision, revision)
  }
})

test('a watchout exceeding the profile limit, including during an optional decision, leaves FSRS and evidence alone', async t => {
  const env = await fixture(t, 'migrated')
  env.recentDialogue = () => 'Learner: I tried two visitors'
  const p = store.paths(env.cwd)
  const watchouts = Array.from({ length: 29 }, (_, i) => 'item ' + i)
  await store.writeJson(p.course, { ...course, learner: { ...course.learner, watchouts } })
  const initial = [await store.requireKp(env.cwd, 'count'), await store.readJson(p.reviews)]
  let calls = 0
  const service = { async decide() {
    calls++
    await learnMap.execute({ action: 'update', learnerPatch: { addWatchout: 'last slot' } }, env)
    return { answers: { only_echoed_hint: { noul: 0 }, lacks_independent_evidence: { noul: 0 } } }
  } }
  const record = { action: 'record', kpId: 'count', kind: 'recall', recall: 'good', summary: 'counted an empty set', watchout: 'item 31' }
  await withDecisionConfig({ enabled: true, service }, async () => {
    for (let retry = 0; retry < 2; retry++) {
      await assert.rejects(learnReview.execute(record, env), { status: 400, code: 'INVALID_REQUEST' })
      assert.deepEqual([await store.requireKp(env.cwd, 'count'), await store.readJson(p.reviews)], initial)
    }
  })
  assert.equal(calls, 1, 'preflight detects the full profile on retry')
  assert.equal((await store.requireCourse(env.cwd)).learner.watchouts.length, 30)
})

test('read actions see committed SQLite data without waiting for unrelated staged writes', { timeout: 5000 }, async t => {
  const env = await fixture(t)
  const started = Promise.withResolvers(), waiting = Promise.withResolvers()
  const writer = store.withWorkspaceWrite(env.cwd, async () => {
    await learnNote.execute({ action: 'save', kpId: 'count', intuition: 'pending intuition' }, env)
    await learnMap.execute({ action: 'save', expected: (await readMapSnapshot(env.cwd)).revision, goal: 'pending goal', chapters: [{ title: 'Chapter', kps: [{ id: 'count', title: 'Count', renameFrom: 'COUNT' }] }] }, env)
    started.resolve()
    await waiting.promise
  })
  await started.promise
  try {
    assert.match((await learnMap.execute({ action: 'read' }, env)).text, /读懂 SQL/)
    assert.doesNotMatch((await learnNote.execute({ action: 'read', kpId: 'count' }, env)).text, /pending/)
    assert.doesNotMatch((await learnNote.execute({ action: 'export' }, env)).text, /pending/)
    assert.doesNotMatch((await learnReview.execute({ action: 'due' }, env)).text, /pending/)
  } finally {
    waiting.resolve()
    await writer
  }
  assert.match((await learnMap.execute({ action: 'read' }, env)).text, /pending goal/)
  assert.match((await learnNote.execute({ action: 'read', kpId: 'count' }, env)).text, /pending intuition/)
})
