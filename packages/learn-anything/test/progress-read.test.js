import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { apply } from '../src/host/index.js'
import { computeLearnStats, mapRevision, readMapSnapshot, readNoteSnapshot } from '../src/host/model.js'
import { learnMap } from '../src/host/tools.js'
import { registerLearningApi } from '../src/host/ui.js'
import * as store from '../src/host/store.js'

const marker = 'private-notebook-content'
const course = { goal: 'SQL', chapters: [{ id: 'chapter', title: 'Aggregates', kpIds: ['old', 'new', 'hidden'] }] }
const points = [
  { id: 'old', title: 'Old', models: [{ phase: 'describe', targetMap: { examples: [{ input: 'a', output: 'b' }] } }] },
  { id: 'new', title: 'New', status: 'fluent', capability: { verified: true, peakLevel: 3 }, prerequisites: ['old'],
    notebook: { intuition: marker }, facts: [{ prompt: marker }], evidence: [{ summary: marker }],
    reviewReceipts: { ids: [marker], fingerprints: [marker] } },
  { id: 'hidden', title: 'Skipped', skipped: true, mastery: 'expert' },
  { id: 'detached', title: 'Detached', status: 'fluent' },
]

async function workspace(t, seed = true) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-progress-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const paths = store.paths(cwd)
  if (seed) await store.withWorkspaceWrite(cwd, async () => {
    await store.writeJson(paths.course, course)
    for (const point of points) await store.writeJson(paths.kp(point.id), point)
    await store.writeJson(paths.reviews, { cards: { 'old/example': { card: { due: '2000-01-01' } } } })
    await store.appendJsonl(paths.verifications, { answer: marker })
    await store.appendJsonl(paths.diagnoses, { note: marker })
  })
  return { cwd, paths }
}

test('standalone and Web progress reads project in SQLite without parsing notebooks or logs in JS', async t => {
  const { cwd, paths } = await workspace(t)
  const before = await readFile(paths.database)
  const routes = new Map()
  registerLearningApi({
    sessions: new Map([['tutor', { header: { agentPreset: 'learn-tutor', cwd } }]]),
    effect: setup => setup(),
    connection: { fetch: { register: route => routes.set(route.path, route.fetch) } },
  })
  async function request(action) {
    const path = '/api/learn-anything/' + action
    const response = await routes.get(path)(new Request('http://localhost' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'tutor' }),
    }))
    assert.equal(response.status, 200)
    return (await response.json()).value
  }

  const parse = JSON.parse
  const guard = t.mock.method(JSON, 'parse', function (value, ...args) {
    if (typeof value === 'string' && value.includes(marker)) throw new Error('Full learner data reached JSON.parse')
    return parse(value, ...args)
  })
  const map = await readMapSnapshot(cwd)
  assert.equal(map.revision, mapRevision(course, points))
  assert.deepEqual(map.view.stats.current, { id: 'old', title: 'Old', status: 'exploring' })
  assert.equal(map.view.stats.mastered, 1)
  assert.equal(map.view.stats.due, 1)
  assert.equal(map.view.stats.total, 2)
  assert.equal(map.view.stats.skipped, 1)
  assert.deepEqual(await computeLearnStats(cwd), map.view.stats)
  assert.deepEqual(await request('status/read'), map.view.stats)
  assert.deepEqual(await request('map/read'), map)
  guard.mock.restore()

  assert.deepEqual(await readFile(paths.database), before)
  assert.equal((await readNoteSnapshot(cwd, 'new')).view.intuition, marker)
})

test('direct and registered learn_map reads each fetch one compact snapshot and retain cancellation and session checks', async t => {
  const { cwd } = await workspace(t)
  const tools = new Map()
  await apply({
    tools: { register: tool => tools.set(tool.name, tool), guard() {} },
    sessionProjections: { register() {} }, systemPrompt: { section() {} },
    logger: () => ({}), inject() {},
    effect(setup) { const dispose = setup(); if (dispose) t.after(dispose) },
  })
  const args = { action: 'read' }
  const env = { cwd, now: () => new Date() }
  const tool = tools.get('learn_map')
  const agent = { session: { id: 'tutor', header: { cwd, agentPreset: 'learn-tutor' } } }
  const parse = JSON.parse
  let courses = 0
  t.mock.method(JSON, 'parse', function (value, ...rest) {
    if (typeof value === 'string' && value.includes(marker)) throw new Error('Full snapshot loaded for a map read')
    const result = parse(value, ...rest)
    if (result?.goal === course.goal && result.chapters) courses++
    return result
  })
  const direct = await learnMap.execute(args, env)
  assert.equal(courses, 1)
  assert.equal(direct.revision, mapRevision(course, points))
  const hosted = await tool.execute(args, { agent })
  assert.equal(courses, 2)
  assert.deepEqual(hosted, { text: direct.text, stats: direct.stats })

  const signal = AbortSignal.abort()
  await assert.rejects(learnMap.execute(args, { ...env, signal }), { name: 'AbortError' })
  await assert.rejects(tool.execute(args, { agent, signal }), { name: 'AbortError' })
  agent.session.header.origin = 'subagent'
  await assert.rejects(tool.execute(args, { agent }), /tutor workspace/)
  assert.equal(courses, 2)
})

test('progress reuses read snapshots across commits and nested pending writes without aliasing', async t => {
  const { cwd, paths } = await workspace(t)
  const { promise: started, resolve: signal } = Promise.withResolvers()
  const { promise: resume, resolve: release } = Promise.withResolvers()
  const reading = store.withWorkspaceRead(cwd, async () => {
    signal()
    await resume
    assert.equal((await computeLearnStats(cwd)).goal, 'SQL')
  })
  await started
  try {
    await store.withWorkspaceWrite(cwd, async () => {
      await store.writeJson(paths.course, { ...course, goal: 'Pending' })
      assert.equal((await computeLearnStats(cwd)).goal, 'Pending')
      const docs = await store.readProgressDocuments(cwd)
      assert.equal(docs['kp/new'].notebook, undefined)
      assert.equal(docs['kp/new'].reviewReceipts, undefined)
      docs['kp/new'].capability.verified = false
      docs.course.goal = 'Discard'
      const { view } = await readMapSnapshot(cwd)
      assert.equal(view.stats.mastered, 1)
      assert.equal(view.goal, 'Pending')
    })
  } finally { release() }
  await reading
  assert.equal((await computeLearnStats(cwd)).goal, 'Pending')
  assert.deepEqual(await store.requireKp(cwd, 'new'), points[1])
})

test('a replacement database and matching marker cannot take over a pending progress read', async t => {
  const { cwd, paths } = await workspace(t)
  await store.withWorkspaceRead(cwd, async () => {
    const db = new DatabaseSync(paths.database)
    try { db.exec("UPDATE metadata SET instance_id='replacement'") } finally { db.close() }
    await writeFile(paths.backend, JSON.stringify({ version: 1, backend: 'sqlite', instanceId: 'replacement' }))
    await assert.rejects(computeLearnStats(cwd), { code: 'LEARN_CONFLICT' })
    await assert.rejects(readMapSnapshot(cwd), { code: 'LEARN_CONFLICT' })
  })
  assert.equal((await computeLearnStats(cwd)).goal, 'SQL')
})

test('progress never initializes an empty workspace or falls back to unmigrated JSON', async t => {
  const { cwd, paths } = await workspace(t, false)
  assert.equal(await computeLearnStats(cwd), null)
  assert.equal(await readMapSnapshot(cwd), null)
  await mkdir(paths.root)
  await writeFile(paths.course, JSON.stringify(course))
  await assert.rejects(computeLearnStats(cwd), { code: 'MIGRATION_REQUIRED' })
  await assert.rejects(readMapSnapshot(cwd), { code: 'MIGRATION_REQUIRED' })
})

test('route reads reject corrupted documents, skipped logs and mismatched database identity', async t => {
  for (const sql of [
    "UPDATE documents SET payload='[]' WHERE key='kp/detached'",
    "PRAGMA ignore_check_constraints=ON; UPDATE documents SET payload='{' WHERE key='kp/new'",
    "UPDATE verifications SET payload='false'",
    "UPDATE diagnoses SET payload='[]'",
    "UPDATE metadata SET instance_id='replacement'",
  ]) {
    const { cwd, paths } = await workspace(t)
    const db = new DatabaseSync(paths.database)
    try { db.exec(sql) } finally { db.close() }
    await assert.rejects(readMapSnapshot(cwd), /learner (documents|events|database)/i)
    await assert.rejects(computeLearnStats(cwd), /learner (documents|events|database)/i)
  }
})
