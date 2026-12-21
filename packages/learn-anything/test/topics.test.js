import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { test } from 'node:test'
import { createLearningTopics, standaloneTopicsRoot } from '../src/host/topics.js'
import { exportStore } from '../src/host/migrate.js'
import * as store from '../src/host/store.js'

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'learning-topics-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const sessions = new Map()
  const archives = []
  const attached = new Map()
  function saveSession(id, cwd, extra = {}) {
    sessions.set(id, { id, header: { id, cwd, agentPreset: 'learn-tutor', ...extra }, events: [], [Symbol.dispose]() {} })
  }
  const ctx = {
    get: (name) => name === 'workspaceRegistry' ? {
      archivedSessionIds: archives,
      async create(path) { return { path, async attachSession(id) { attached.set(id, path) } } },
    } : undefined,
    sessions: { get: (id) => sessions.get(id), flush: async () => true },
    sessionQuery: {
      async observeSession(id) {
        if (sessions.has(id)) return sessions.get(id)
        throw Object.assign(new Error('session missing'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      },
    },
    sessionController: {
      async create({ sessionId, cwd, agentPreset }) {
        assert.ok(!sessions.has(sessionId), 'same request starts only one session')
        saveSession(sessionId, cwd, { agentPreset })
        return { sessionId }
      },
    },
  }
  return { base, ctx, sessions, archives, attached, saveSession }
}

test('existing workspace, isolated topics, and resume guards survive reopen', async (t) => {
  const { base, ctx, sessions, archives, attached, saveSession } = await fixture(t)
  const notes = join(base, 'notes')
  await mkdir(notes)
  saveSession('old-tutor', notes)
  const config = { topicsRoot: join(base, 'managed'), existingTopics: [{ name: 'History', cwd: notes, sessionId: 'old-tutor' }] }
  let topics = createLearningTopics(ctx, config)
  t.after(() => topics.close())
  const [history] = topics.list()
  const open = (mode, requestId, topicId = history.topicId) => topics.open({ topicId, mode, requestId })
  assert.deepEqual(await open('resume', 'history'), { ...history, sessionId: 'old-tutor', created: false })
  await store.withWorkspaceWrite(notes, () => store.writeJson(store.paths(notes).course, { goal: 'Saved course', status: 'planning', chapters: [] }))
  const summary = await topics.summary(history.topicId)
  assert.equal(summary.courseName, 'Saved course')

  const isolated = topics.create('Separate', 'create-one')
  assert.deepEqual(topics.create('  ＳＥＰＡＲＡＴＥ '), isolated)
  assert.equal((await topics.summary(isolated.topicId)).courseName, null)
  const separate = await open('resume', 'separate', isolated.topicId)
  const other = sessions.get(separate.sessionId).header.cwd
  const [fresh, retry] = await Promise.all([open('fresh', 'fresh'), open('fresh', 'fresh')])
  assert.deepEqual(fresh, retry)
  assert.notEqual(fresh.sessionId, 'old-tutor')
  assert.equal(sessions.get(fresh.sessionId).header.cwd, notes)
  assert.notEqual(other, notes)
  assert.equal(other, join(config.topicsRoot, isolated.topicId))
  assert.equal(attached.get(separate.sessionId), other)
  assert.throws(() => topics.rename(isolated.topicId, 'History'), /already exists/)
  const renamed = { ...isolated, name: 'Renamed' }
  assert.deepEqual(topics.rename(isolated.topicId, 'Renamed'), renamed)
  assert.deepEqual(topics.create('Separate', 'create-one'), renamed)
  assert.throws(() => topics.create('Different', 'create-one'), /different parameters/)
  assert.equal((await open('resume', 'after-rename', isolated.topicId)).sessionId, separate.sessionId)
  assert.deepEqual(await topics.summary(history.topicId), summary)
  await assert.rejects(open('fresh', 'fresh', isolated.topicId), /different parameters/)
  await assert.rejects(open('resume', 'path', notes), /Invalid learning topic ID/)

  topics.close()
  topics = createLearningTopics(ctx, config)
  assert.equal((await open('fresh', 'fresh')).sessionId, fresh.sessionId)
  assert.equal((await open('resume', 'next')).sessionId, fresh.sessionId)
  archives.push(fresh.sessionId)
  const recovered = await open('resume', 'archive')
  assert.notEqual(recovered.sessionId, fresh.sessionId)
  saveSession(recovered.sessionId, other)
  const relocated = await open('resume', 'wrong-directory')
  assert.notEqual(relocated.sessionId, recovered.sessionId)
  saveSession(relocated.sessionId, notes, { origin: 'subagent' })
  const child = await open('resume', 'child')
  assert.notEqual(child.sessionId, relocated.sessionId)
  sessions.get(child.sessionId).events.push({ type: 'agent-preset/selected', data: { agentPreset: 'standard' } })
  const changedPreset = await open('resume', 'changed-preset')
  assert.notEqual(changedPreset.sessionId, child.sessionId)
  sessions.delete(changedPreset.sessionId)
  assert.equal((await open('resume', 'deleted')).created, true)
  topics.rename(history.topicId, 'History renamed')
  const reusedName = topics.create('History', 'formerly-registered-name')
  topics.close()
  topics = createLearningTopics(ctx, config)
  assert.equal(topics.list().find((topic) => topic.name === 'History renamed').topicId, history.topicId)
  assert.equal(topics.list().find((topic) => topic.name === 'History').topicId, reusedName.topicId)

  const session = sessions.get(separate.sessionId)
  session.events.push({ type: 'turn/start' }, { type: 'user/message', data: { source: { kind: 'user', principal: { kind: 'shared' } } } })
  assert.equal(await topics.allowsCoordinator(session), false)
  await rm(other, { recursive: true })
  await symlink(notes, other)
  await assert.rejects(topics.summary(isolated.topicId), /path changed/)
})

test('an interrupted create recovers the reserved ID after reopen', async (t) => {
  const { base, ctx, sessions } = await fixture(t)
  const nativeCreate = ctx.sessionController.create
  ctx.sessionController.create = async (request) => {
    await nativeCreate(request)
    throw new Error('reply interrupted')
  }
  const config = { topicsRoot: base }
  let topics = createLearningTopics(ctx, config)
  t.after(() => topics.close())
  const { topicId } = topics.create('Recoverable')
  const args = { topicId, mode: 'fresh', requestId: 'once' }
  await assert.rejects(topics.open(args), /reply interrupted/)
  topics.close()
  topics = createLearningTopics(ctx, config)
  assert.equal((await topics.open(args)).sessionId, [...sessions.keys()][0])
  assert.equal(sessions.size, 1)
})


test('symbolic links in the managed root and registration are rejected', async (t) => {
  const { base, ctx } = await fixture(t)
  const target = join(base, 'physical')
  const link = join(base, 'alias')
  await mkdir(target)
  await symlink(target, link)
  const managed = createLearningTopics(ctx, { topicsRoot: join(link, 'managed') })
  assert.throws(() => managed.list(), /symbolic link/)
  const registered = createLearningTopics(ctx, {
    topicsRoot: join(base, 'managed'), existingTopics: [{ name: 'Alias', cwd: link }],
  })
  assert.throws(() => registered.list(), /symbolic link/)
})

test('a summary counts verified active points only and retains the SuperAgent next shape', async (t) => {
  const { base, ctx } = await fixture(t)
  const topics = createLearningTopics(ctx, { topicsRoot: base })
  t.after(() => topics.close())
  const topic = topics.create('Queries')
  const cwd = join(base, topic.topicId)
  const paths = store.paths(cwd)
  assert.deepEqual(await topics.summary(topic.topicId), {
    ...topic, courseName: null, total: 0, mastered: 0, due: 0, next: { kind: 'plan' },
  })
  const points = [
    { id: 'self', title: 'Manual', status: 'fluent', statusSource: 'learner', capability: { peakLevel: 4, verified: false } },
    { id: 'proof', title: 'Observed', status: 'fluent', capability: { peakLevel: 3, verified: true } },
    { id: 'old', title: 'Retained', mastery: 'proficient' },
    { id: 'hidden', title: 'Skipped', status: 'skipped', capability: { verified: true } },
    { id: 'next', title: 'Nulls', status: 'exploring' },
  ]
  await store.withWorkspaceWrite(cwd, async () => {
    await store.writeJson(paths.course, { goal: 'Count buyers', chapters: [{ title: 'Queries', kpIds: points.map(kp => kp.id) }] })
    for (const kp of points) await store.writeJson(paths.kp(kp.id), kp)
    await store.writeJson(paths.reviews, { cards: { hidden: { card: { due: '2000-01-01' } } } })
  })
  const summary = await topics.summary(topic.topicId)
  assert.deepEqual(summary, {
    ...topic, courseName: 'Count buyers', mastered: 2, total: 4, due: 0,
    next: { kind: 'continue', id: 'next', title: 'Nulls' },
  })
  await store.writeJson(paths.reviews, { cards: { 'old/model': { card: { due: '2000-01-01' } } } })
  assert.deepEqual(await topics.summary(topic.topicId), { ...summary, due: 1, next: { kind: 'review' } })
})

test('summary follows an active bookmark without forwarding tutor details, even when reviews are due', async (t) => {
  const { base, ctx } = await fixture(t)
  const topics = createLearningTopics(ctx, { topicsRoot: base })
  t.after(() => topics.close())
  const topic = topics.create('Visitors')
  const cwd = join(base, topic.topicId)
  const paths = store.paths(cwd)
  const course = {
    goal: 'Run a report', chapters: [{ title: 'Orders', kpIds: ['first', 'last'] }],
    resume: {
      kpId: 'last', headline: 'Private task', nextStep: 'Private instruction',
      openQuestion: 'Private clue', artifacts: ['playground/private.sql'],
    },
  }
  const first = { id: 'first', title: 'Count rows' }
  const last = {
    id: 'last', title: 'Count guests', status: 'fluent', statusSource: 'learner',
    notebook: { intuition: 'Private note' }, capability: { activeDifficulty: 'Private difficulty', verified: false },
  }
  await store.withWorkspaceWrite(cwd, async () => {
    await store.writeJson(paths.course, course)
    await store.writeJson(paths.kp(first.id), first)
    await store.writeJson(paths.kp(last.id), last)
  })
  const summary = () => topics.summary(topic.topicId)
  const expected = { ...topic, courseName: course.goal, total: 2, mastered: 0, due: 0 }
  const bookmark = { id: last.id, title: last.title }
  assert.deepEqual(await summary(), { ...expected, next: { kind: 'continue', ...bookmark } })
  await store.writeJson(paths.reviews, { cards: { last: { card: { due: '2000-01-01' } } } })
  assert.deepEqual(await summary(), { ...expected, due: 1, next: { kind: 'review' }, resume: bookmark })

  const fallback = { ...expected, total: 1, next: { kind: 'continue', ...first } }
  await store.writeJson(paths.kp(last.id), { ...last, status: 'skipped' })
  assert.deepEqual(await summary(), fallback, 'skipped bookmarks and their cards are hidden')
  await store.writeJson(paths.course, { ...course, chapters: [{ title: 'Orders', kpIds: ['first'] }] })
  await store.writeJson(paths.kp(last.id), last)
  assert.deepEqual(await summary(), fallback, 'detached bookmarks and their cards are hidden')
})

test('summary requires verified progress to complete a nonempty route', async (t) => {
  const { base, ctx } = await fixture(t)
  const topics = createLearningTopics(ctx, { topicsRoot: base })
  t.after(() => topics.close())
  const topic = topics.create('Self assessment')
  const cwd = join(base, topic.topicId)
  const paths = store.paths(cwd)
  const point = { id: 'count', title: 'Count rows', status: 'fluent', statusSource: 'learner' }
  const summary = () => topics.summary(topic.topicId)
  await store.withWorkspaceWrite(cwd, async () => {
    await store.writeJson(paths.course, { goal: 'SQL', chapters: [{ title: 'Orders', kpIds: ['count'] }] })
    await store.writeJson(paths.kp(point.id), point)
  })
  const expected = { ...topic, courseName: 'SQL', total: 1, mastered: 0, due: 0 }
  assert.deepEqual(await summary(), { ...expected, next: { kind: 'continue', id: point.id, title: point.title } })
  const verified = { ...point, statusSource: 'system', capability: { verified: true } }
  await store.writeJson(paths.kp(point.id), verified)
  assert.deepEqual(await summary(), { ...expected, mastered: 1, next: { kind: 'complete' } })
  await store.writeJson(paths.kp(point.id), { ...verified, status: 'skipped' })
  assert.deepEqual(await summary(), { ...expected, total: 0, next: { kind: 'plan' } })
})

test('coordinator writes require an owner message in this turn and reject shared, archived and delegated sessions', async (t) => {
  const { base, ctx, sessions, saveSession, archives } = await fixture(t)
  const topics = createLearningTopics(ctx, { topicsRoot: base })
  t.after(() => topics.close())
  saveSession('main', base, { agentPreset: 'superagent' })
  const main = sessions.get('main')
  const allowed = () => topics.allowsCoordinator(main, undefined, true)
  assert.equal(topics.allowsCoordinatorSession(main), true)
  for (const extra of [{ id: 'other' }, { origin: 'subagent' }, { delegationDepth: 1 }]) {
    assert.equal(topics.allowsCoordinatorSession({ id: main.id, header: { ...main.header, ...extra } }), false)
  }
  main.events.push({ type: 'turn/start' }, { type: 'user/message', data: { source: { kind: 'user' } } })
  assert.equal(await allowed(), true)
  main.events.push({ type: 'turn/start' }, { type: 'user/message', data: { source: { kind: 'schedule' } } })
  assert.equal(await allowed(), false)
  assert.equal(await topics.allowsCoordinator(main), true, 'scheduled read-only briefings can summarize')
  main.events.push({ type: 'user/message', data: { source: { kind: 'user', principal: { kind: 'shared' } } } })
  assert.equal(await topics.allowsCoordinator(main), false)
  main.events.push({ type: 'turn/start' }, { type: 'user/message', data: { source: { kind: 'user' } } })
  archives.push(main.id)
  assert.equal(topics.allowsCoordinatorSession(main), false)
  assert.equal(await allowed(), false)
  archives.pop()
  saveSession('main', base, { delegationDepth: 1 })
  assert.equal(await topics.allowsCoordinator(main), false, 're-check the observed session')
})

test('instance topics keep independent databases across restart and refuse mismatched or missing bindings', async t => {
  const { base, ctx } = await fixture(t)
  const before = process.env.CORILO_INSTANCE_ROOT
  t.after(() => {
    if (before == null) delete process.env.CORILO_INSTANCE_ROOT
    else process.env.CORILO_INSTANCE_ROOT = before
  })
  process.env.CORILO_INSTANCE_ROOT = base
  let topics = createLearningTopics(ctx)
  t.after(() => topics.close())
  const cwd = id => join(base, 'learning', id)
  const first = topics.create('Counting', 'one').topicId
  const second = topics.create('Limits', 'two').topicId
  const paths = store.paths(cwd(first))
  assert.equal(paths.database, join(base, 'data/learning/topics', first, 'learner.sqlite'))
  assert.equal(paths.materialsDir, join(cwd(first), '.learn/materials'))
  await store.writeJson(paths.course, { goal: 'Counting', status: 'planning', chapters: [] })
  assert.equal(store.detectBackend(cwd(second)), 'empty')
  topics.close()
  topics = createLearningTopics(ctx)
  assert.equal(topics.list().length, 2)
  assert.equal((await store.requireCourse(cwd(first))).goal, 'Counting')
  await assert.rejects(exportStore(cwd(first), join(cwd(first), '.learn/export')), /outside/)
  await exportStore(cwd(first), join(base, 'export'))
  assert.equal(JSON.parse(await readFile(join(base, 'export/.learn/course.json'))).goal, 'Counting')
  delete process.env.CORILO_INSTANCE_ROOT
  assert.throws(() => store.paths(cwd(first)), /original Corilo/)
  process.env.CORILO_INSTANCE_ROOT = base
  await writeFile(join(cwd(first), '.learn/.corilo-topic'), await readFile(join(cwd(second), '.learn/.corilo-topic')))
  await assert.rejects(topics.summary(first), /identity mismatch/)
  assert.throws(() => store.paths(cwd(first)), /identity mismatch/)
  topics.close()
  await rename(join(base, 'data/learning/topics.sqlite'), join(base, 'saved'))
  assert.throws(() => topics.list(), /without a registry/)
})

test('standalone installations fall back to DSH_HOME or ~/.dsh without requiring /var/lib/deepseek-harness', async t => {
  const { base, ctx } = await fixture(t)
  const prevInstance = process.env.CORILO_INSTANCE_ROOT
  const prevDshHome = process.env.DSH_HOME
  t.after(() => {
    if (prevInstance == null) delete process.env.CORILO_INSTANCE_ROOT
    else process.env.CORILO_INSTANCE_ROOT = prevInstance
    if (prevDshHome == null) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
  })
  delete process.env.CORILO_INSTANCE_ROOT
  const dshHome = join(base, 'dsh-home')
  process.env.DSH_HOME = dshHome

  assert.equal(standaloneTopicsRoot({ DSH_HOME: dshHome }), join(dshHome, 'corilo-learn-anything', 'topics'))
  assert.equal(standaloneTopicsRoot({}), join(homedir(), '.dsh', 'corilo-learn-anything', 'topics'))

  const topics = createLearningTopics(ctx)
  t.after(() => topics.close())
  assert.deepEqual(topics.list(), [])
  const created = topics.create('Standalone Rust', 'standalone-req')
  const reopened = await topics.open({ topicId: created.topicId, mode: 'resume', requestId: 'standalone-open' })
  assert.equal(reopened.created, true)
  assert.equal(topics.list().length, 1)
  assert.equal((await topics.summary(created.topicId)).name, 'Standalone Rust')

  // Reject invisible Unicode format chars (e.g. ZWSP) in topic names
  assert.throws(() => topics.create('\u200B', 'zwsp-req'), /Topic name must be 1–120 characters/)
})

test('standaloneTopicsRoot safely falls back for managed v3 instances and unreadable legacy directories', async t => {
  const { chmod } = await import('node:fs/promises')
  const base = await mkdtemp(join(tmpdir(), 'learning-root-probe-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const fallback = join(homedir(), '.dsh', 'corilo-learn-anything', 'topics')

  // 1. Explicit DSH_HOME always wins even when a writable legacy instance exists
  const writableLegacy = join(base, 'writable-legacy')
  const writableLearning = join(writableLegacy, 'learning')
  await mkdir(writableLearning, { recursive: true })
  const dshHome = join(base, 'isolated-home')
  assert.equal(standaloneTopicsRoot({ DSH_HOME: dshHome }, writableLegacy), join(dshHome, 'corilo-learn-anything', 'topics'))
  assert.equal(standaloneTopicsRoot({}, writableLegacy), writableLearning)

  // 2. Managed v3 instance (data/learning/topics.sqlite) is skipped when CORILO_INSTANCE_ROOT is unset
  const managedLegacy = join(base, 'managed-legacy')
  await mkdir(join(managedLegacy, 'learning'), { recursive: true })
  await mkdir(join(managedLegacy, 'data', 'learning'), { recursive: true })
  await writeFile(join(managedLegacy, 'data', 'learning', 'topics.sqlite'), '')
  assert.equal(standaloneTopicsRoot({}, managedLegacy), fallback)

  // 3. Unreadable legacy directory (EACCES) falls back without throwing
  const lockedLegacy = join(base, 'locked-legacy')
  const lockedLearning = join(lockedLegacy, 'learning')
  await mkdir(lockedLearning, { recursive: true })
  await chmod(lockedLearning, 0o000)
  await chmod(lockedLegacy, 0o000)
  try {
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      assert.equal(standaloneTopicsRoot({}, lockedLegacy), fallback)
    }
  } finally {
    await chmod(lockedLegacy, 0o700).catch(() => {})
    await chmod(lockedLearning, 0o700).catch(() => {})
  }
})
