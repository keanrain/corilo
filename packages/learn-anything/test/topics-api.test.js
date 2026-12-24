import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createLearningTopics } from '../src/host/topics.js'
import { registerLearningApi } from '../src/host/ui.js'
import * as store from '../src/host/store.js'

const UNKNOWN_UUID = '00000000-0000-0000-0000-000000000000'

async function createHarness(t, { withTopics = true, config = {} } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'learn-topics-api-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const topicsRoot = join(base, 'managed')
  const routes = new Map()
  const sessions = new Map()
  const archives = []
  const attached = new Map()
  const disposers = []

  function saveSession(id, cwd, extra = {}) {
    const session = {
      id,
      header: { id, cwd, agentPreset: 'learn-tutor', ...extra },
      events: [],
      get seq() { return this.events.length },
      eventAt(i) { return this.events[i] },
      [Symbol.dispose]() {},
    }
    sessions.set(id, session)
    return session
  }

  const services = {
    workspaceRegistry: {
      archivedSessionIds: archives,
      environments: { mainDirectory: (id) => id.slice('env:'.length) },
      async create(path) {
        return { defaultEnvironmentId: `env:${path}`, async attachSession(id) { attached.set(id, path) } }
      },
    },
  }

  const ctx = {
    get: key => services[key],
    sessions: { get: id => sessions.get(id), flush: async () => true },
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
    connection: { fetch: { register(route) { routes.set(route.path, route) } } },
    effect(setup) {
      const dispose = setup()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
  }

  t.after(() => { for (const dispose of disposers.reverse()) dispose() })

  let topics = null
  if (withTopics) {
    topics = createLearningTopics(ctx, { topicsRoot, ...config })
    t.after(() => topics.close())
    services.learningTopics = topics
  }
  registerLearningApi(ctx)

  const request = async (path, body = {}, { status = 200, code, type = 'application/json', raw, signal } = {}) => {
    const route = routes.get('/api/learn-anything/' + path)
    assert.ok(route, `missing route /api/learn-anything/${path}`)
    const response = await route.fetch(new Request('http://localhost' + route.path, {
      method: 'POST',
      body: raw ?? JSON.stringify(body),
      headers: { 'content-type': type },
      signal,
    }))
    const data = await response.json()
    assert.equal(response.status, status, JSON.stringify(data.error ?? data))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(data.ok, status === 200)
    if (data.ok) return data.value
    assert.equal(data.error.code, code)
    assert.equal(typeof data.error.message, 'string')
    return data.error
  }

  return { base, topicsRoot, routes, sessions, archives, attached, saveSession, services, ctx, topics, request }
}

test('topics routes return 503 TOPICS_UNAVAILABLE when learningTopics service is not provided', async t => {
  const { routes, request } = await createHarness(t, { withTopics: false })
  for (const name of ['topics/list', 'topics/create', 'topics/rename', 'topics/open']) {
    const route = routes.get('/api/learn-anything/' + name)
    assert.ok(route)
    assert.deepEqual(route.methods, ['POST'])
    assert.equal(route.requestBody, 'streaming')
  }
  const unavailable = { status: 503, code: 'TOPICS_UNAVAILABLE' }
  const errList = await request('topics/list', {}, unavailable)
  assert.equal(errList.message, 'Learning topics service unavailable.')
  await request('topics/create', { name: 'Calculus' }, unavailable)
  await request('topics/rename', { topicId: UNKNOWN_UUID, name: 'Algebra' }, unavailable)
  await request('topics/open', { topicId: UNKNOWN_UUID }, unavailable)
})

test('topics routes reject non-JSON, unexpected fields, invalid types and blank topic titles', async t => {
  const { request } = await createHarness(t)
  const invalid = { status: 400, code: 'INVALID_REQUEST' }
  const emptyTitle = { status: 400, code: 'EMPTY_TITLE' }
  const badMedia = { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', type: 'text/plain' }

  for (const path of ['topics/list', 'topics/create', 'topics/rename', 'topics/open']) {
    await request(path, {}, badMedia)
    for (const raw of ['{', '[]', 'null', '"str"', '123', '{"__proto__":{}}']) {
      await request(path, {}, { ...invalid, raw })
    }
    await request(path, { sessionId: 'tutor' }, invalid)
  }

  await request('topics/list', { extra: true }, invalid)

  for (const blank of ['', '   ', '\t\n ']) {
    const err = await request('topics/create', { name: blank }, emptyTitle)
    assert.equal(err.message, 'Topic name is required.')
  }
  await request('topics/create', {}, invalid)
  await request('topics/create', { name: 42 }, invalid)
  await request('topics/create', { name: 'Physics', open: 'false' }, invalid)
  await request('topics/create', { name: 'Physics', requestId: '' }, invalid)
  await request('topics/create', { name: 'Physics', requestId: 123 }, invalid)
  await request('topics/create', { name: 'Physics', requestId: 'has spaces' }, invalid)
  await request('topics/create', { name: 'x'.repeat(121) }, invalid)
  await request('topics/create', { name: 'Physics', extra: 1 }, invalid)

  const created = await request('topics/create', { name: 'Geometry', open: false })
  for (const blank of ['', '   ', '\n\t']) {
    const err = await request('topics/rename', { topicId: created.topicId, name: blank }, emptyTitle)
    assert.equal(err.message, 'Topic name is required.')
  }
  await request('topics/rename', { topicId: '', name: 'Valid' }, invalid)
  await request('topics/rename', { topicId: 123, name: 'Valid' }, invalid)
  await request('topics/rename', { topicId: 'not-a-uuid', name: 'Valid' }, invalid)
  await request('topics/rename', { topicId: created.topicId, name: null }, invalid)
  await request('topics/rename', { topicId: created.topicId, name: 'Valid', extra: 1 }, invalid)

  await request('topics/open', {}, invalid)
  await request('topics/open', { topicId: '' }, invalid)
  await request('topics/open', { topicId: 'not-a-uuid' }, invalid)
  await request('topics/open', { topicId: created.topicId, mode: 'other' }, invalid)
  await request('topics/open', { topicId: created.topicId, mode: null }, invalid)
  await request('topics/open', { topicId: created.topicId, requestId: '' }, invalid)
  await request('topics/open', { topicId: created.topicId, requestId: 'bad id' }, invalid)
  await request('topics/open', { topicId: created.topicId, extra: 1 }, invalid)
})

test('topics/create supports open true vs false, idempotent requestId retries, rename conflicts and 404 lookup', async t => {
  const { request, sessions, attached, topicsRoot } = await createHarness(t)

  const closed = await request('topics/create', { name: '  Topology  ', open: false, requestId: 'req-closed' })
  assert.equal(closed.name, 'Topology')
  assert.equal(closed.sessionId, null)
  assert.equal(closed.created, false)
  assert.equal(sessions.size, 0)

  const opened = await request('topics/create', { name: 'Statistics', requestId: 'req-open' })
  assert.equal(opened.name, 'Statistics')
  assert.equal(typeof opened.sessionId, 'string')
  assert.equal(opened.created, true)
  assert.equal(sessions.size, 1)
  assert.equal(attached.get(opened.sessionId), join(topicsRoot, opened.topicId))

  const retried = await request('topics/create', { name: 'Statistics', open: true, requestId: 'req-open' })
  assert.deepEqual(retried, opened)
  assert.equal(sessions.size, 1)

  await request('topics/create', { name: 'Different Name', requestId: 'req-open' }, {
    status: 400, code: 'INVALID_REQUEST',
  })

  await request('topics/rename', { topicId: opened.topicId, name: 'topology' }, {
    status: 409, code: 'DUPLICATE_TOPIC',
  })
  const renamed = await request('topics/rename', { topicId: opened.topicId, name: 'Probability & Stats' })
  assert.deepEqual(renamed, { topicId: opened.topicId, name: 'Probability & Stats' })

  await request('topics/rename', { topicId: UNKNOWN_UUID, name: 'Missing' }, {
    status: 404, code: 'NOT_FOUND',
  })
  await request('topics/open', { topicId: UNKNOWN_UUID }, {
    status: 404, code: 'NOT_FOUND',
  })
})

test('topics/list returns review, continue, plan, complete and isolated error states in sorted order with accurate due totals', async t => {
  const { base, topicsRoot, request, services } = await createHarness(t)
  const cwdOf = topicId => join(topicsRoot, topicId)

  // Create topics in mixed names so we can verify bucket ranking, descending due sort, and alphabetical tie-breaking.
  const completeTopic = await request('topics/create', { name: 'A Complete Course', open: false })
  const planTopic = await request('topics/create', { name: 'B Empty Plan', open: false })
  const continueAlpha = await request('topics/create', { name: 'C Continue Alpha', open: false })
  const continueBeta = await request('topics/create', { name: 'D Continue Beta', open: false })
  const reviewOne = await request('topics/create', { name: 'E Review One', open: false })
  const reviewThree = await request('topics/create', { name: 'F Review Three', open: false })
  const reviewOneTie = await request('topics/create', { name: 'G Review One Tie', open: false })
  const legacyJson = await request('topics/create', { name: 'H Legacy JSON', open: false })
  const brokenStore = await request('topics/create', { name: 'I Broken Symlink', open: false })

  // 1. Complete state: all active KPs verified fluent, 0 due.
  await store.withWorkspaceWrite(cwdOf(completeTopic.topicId), async () => {
    const p = store.paths(cwdOf(completeTopic.topicId))
    await store.writeJson(p.course, { goal: 'Mastered SQL', chapters: [{ title: 'Ch1', kpIds: ['k1', 'k2'] }] })
    await store.writeJson(p.kp('k1'), { id: 'k1', title: 'Select', status: 'fluent', capability: { peakLevel: 3, verified: true } })
    await store.writeJson(p.kp('k2'), { id: 'k2', title: 'Joins', status: 'fluent', capability: { peakLevel: 4, verified: true } })
  })

  // 2. Plan state: planTopic stays empty (0 active KPs).

  // 3. Continue states: two topics to verify tie-breaking by topics.list() order.
  for (const [topic, goal, kpTitle] of [
    [continueAlpha, 'Learn Rust', 'Ownership'],
    [continueBeta, 'Learn Go', 'Interfaces'],
  ]) {
    await store.withWorkspaceWrite(cwdOf(topic.topicId), async () => {
      const p = store.paths(cwdOf(topic.topicId))
      await store.writeJson(p.course, { goal, chapters: [{ title: 'Basics', kpIds: ['done', 'curr'] }] })
      await store.writeJson(p.kp('done'), { id: 'done', title: 'Intro', status: 'fluent', capability: { peakLevel: 3, verified: true } })
      await store.writeJson(p.kp('curr'), { id: 'curr', title: kpTitle, status: 'exploring' })
    })
  }

  // 4. Review states: reviewOne (due: 1), reviewThree (due: 3 + active resume bookmark), reviewOneTie (due: 1).
  await store.withWorkspaceWrite(cwdOf(reviewOne.topicId), async () => {
    const p = store.paths(cwdOf(reviewOne.topicId))
    await store.writeJson(p.course, { goal: 'Compilers', chapters: [{ title: 'Front', kpIds: ['lex'] }] })
    await store.writeJson(p.kp('lex'), { id: 'lex', title: 'Lexing', status: 'fluent', capability: { peakLevel: 3, verified: true } })
    await store.writeJson(p.reviews, { cards: { lex: { card: { due: '2000-01-01' } } } })
  })

  await store.withWorkspaceWrite(cwdOf(reviewThree.topicId), async () => {
    const p = store.paths(cwdOf(reviewThree.topicId))
    await store.writeJson(p.course, {
      goal: 'Distributed Systems',
      chapters: [{ title: 'Consensus', kpIds: ['raft', 'paxos', 'leases', 'clocks'] }],
      resume: { kpId: 'clocks', headline: 'Private tutor note', nextStep: 'Do not leak' },
    })
    for (const [id, title] of [['raft', 'Raft'], ['paxos', 'Paxos'], ['leases', 'Leases']]) {
      await store.writeJson(p.kp(id), { id, title, status: 'fluent', capability: { peakLevel: 3, verified: true } })
    }
    await store.writeJson(p.kp('clocks'), { id: 'clocks', title: 'Logical Clocks', status: 'exploring' })
    await store.writeJson(p.reviews, {
      cards: {
        raft: { card: { due: '2000-01-01' } },
        paxos: { card: { due: '2000-01-02' } },
        leases: { card: { due: '2000-01-03' } },
      },
    })
  })

  await store.withWorkspaceWrite(cwdOf(reviewOneTie.topicId), async () => {
    const p = store.paths(cwdOf(reviewOneTie.topicId))
    await store.writeJson(p.course, { goal: 'Operating Systems', chapters: [{ title: 'VM', kpIds: ['paging'] }] })
    await store.writeJson(p.kp('paging'), { id: 'paging', title: 'Paging', status: 'fluent', capability: { peakLevel: 3, verified: true } })
    await store.writeJson(p.reviews, { cards: { paging: { card: { due: '2000-01-01' } } } })
  })

  // 5. Legacy JSON workspace (unmigrated .learn/course.json & reviews.json on disk without SQLite backend).
  const legacyLearn = join(cwdOf(legacyJson.topicId), '.learn')
  await mkdir(legacyLearn, { recursive: true })
  await writeFile(join(legacyLearn, 'course.json'), JSON.stringify({ goal: 'Legacy Course', chapters: [] }))
  await writeFile(join(legacyLearn, 'reviews.json'), JSON.stringify({ cards: { old: { card: { due: '2000-01-01' } } } }))

  // 6. Broken workspace (symlinked workspace directory -> STORE_UNAVAILABLE).
  const target = join(base, 'outside')
  await mkdir(target)
  await rm(cwdOf(brokenStore.topicId), { recursive: true, force: true })
  await symlink(target, cwdOf(brokenStore.topicId), 'dir')

  const listed = await request('topics/list', {})
  assert.equal(listed.dueTopics, 3)
  assert.equal(listed.dueTotal, 5)
  assert.deepEqual(listed.topics.map(item => item.name), [
    'F Review Three',
    'E Review One',
    'G Review One Tie',
    'C Continue Alpha',
    'D Continue Beta',
    'B Empty Plan',
    'A Complete Course',
    'H Legacy JSON',
    'I Broken Symlink',
  ])

  assert.deepEqual(listed.topics[0], {
    topicId: reviewThree.topicId,
    name: 'F Review Three',
    courseName: 'Distributed Systems',
    mastered: 3,
    total: 4,
    due: 3,
    next: { kind: 'review' },
    resume: { id: 'clocks', title: 'Logical Clocks' },
  })
  assert.deepEqual(listed.topics[3], {
    topicId: continueAlpha.topicId,
    name: 'C Continue Alpha',
    courseName: 'Learn Rust',
    mastered: 1,
    total: 2,
    due: 0,
    next: { kind: 'continue', id: 'curr', title: 'Ownership' },
  })
  assert.deepEqual(listed.topics[5], {
    topicId: planTopic.topicId,
    name: 'B Empty Plan',
    courseName: null,
    mastered: 0,
    total: 0,
    due: 0,
    next: { kind: 'plan' },
  })
  assert.deepEqual(listed.topics[6], {
    topicId: completeTopic.topicId,
    name: 'A Complete Course',
    courseName: 'Mastered SQL',
    mastered: 2,
    total: 2,
    due: 0,
    next: { kind: 'complete' },
  })
  assert.deepEqual(listed.topics[7], {
    topicId: legacyJson.topicId,
    name: 'H Legacy JSON',
    courseName: null,
    mastered: 0,
    total: 0,
    due: 0,
    next: { kind: 'plan' },
    error: 'MIGRATION_REQUIRED',
  })
  assert.deepEqual(listed.topics[8], {
    topicId: brokenStore.topicId,
    name: 'I Broken Symlink',
    courseName: null,
    mastered: 0,
    total: 0,
    due: 0,
    next: { kind: 'plan' },
    error: 'STORE_UNAVAILABLE',
  })

  // Unmigrated JSON workspace can still open/resume a tutor session cleanly;
  // reading learner records through session-scoped map/read returns 409 MIGRATION_REQUIRED.
  const openedLegacy = await request('topics/open', { topicId: legacyJson.topicId })
  assert.equal(openedLegacy.created, true)
  const resumedLegacy = await request('topics/open', { topicId: legacyJson.topicId, mode: 'resume' })
  assert.equal(resumedLegacy.sessionId, openedLegacy.sessionId)
  assert.equal(resumedLegacy.created, false)
  await request('map/read', { sessionId: openedLegacy.sessionId }, {
    status: 409, code: 'MIGRATION_REQUIRED',
  })

  // Broken symlinked workspace maps to 503 STORE_UNAVAILABLE on topics/open without leaking host paths.
  const storeErr = await request('topics/open', { topicId: brokenStore.topicId }, {
    status: 503, code: 'STORE_UNAVAILABLE',
  })
  assert.ok(!storeErr.message.includes(base))

  // Verify direct MIGRATION_REQUIRED error mapping on topics/* routes as well.
  const realTopics = services.learningTopics
  services.learningTopics = {
    ...realTopics,
    open() {
      throw Object.assign(new Error('unmigrated json'), { code: 'MIGRATION_REQUIRED' })
    },
  }
  const migErr = await request('topics/open', { topicId: legacyJson.topicId }, {
    status: 409, code: 'MIGRATION_REQUIRED',
  })
  assert.equal(migErr.message, 'Migrate JSON learner records to SQLite before opening this workspace.')
  services.learningTopics = realTopics
})

test('topics/open mode resume reuses the live session while fresh creates a new session and keeps .learn/ summary intact', async t => {
  const { topicsRoot, request, sessions } = await createHarness(t)

  const created = await request('topics/create', { name: 'Linear Algebra' })
  assert.equal(created.created, true)
  const firstSessionId = created.sessionId
  assert.ok(sessions.has(firstSessionId))

  const cwd = join(topicsRoot, created.topicId)
  await store.withWorkspaceWrite(cwd, async () => {
    const p = store.paths(cwd)
    await store.writeJson(p.course, {
      goal: 'Matrix Factorizations',
      chapters: [{ title: 'Decompositions', kpIds: ['lu', 'svd'] }],
    })
    await store.writeJson(p.kp('lu'), {
      id: 'lu', title: 'LU Decomposition', status: 'fluent', capability: { peakLevel: 3, verified: true },
    })
    await store.writeJson(p.kp('svd'), { id: 'svd', title: 'Singular Value Decomposition', status: 'exploring' })
  })

  const beforeSummary = (await request('topics/list', {})).topics[0]
  assert.equal(beforeSummary.courseName, 'Matrix Factorizations')
  assert.equal(beforeSummary.mastered, 1)
  assert.equal(beforeSummary.total, 2)
  assert.deepEqual(beforeSummary.next, { kind: 'continue', id: 'svd', title: 'Singular Value Decomposition' })

  const resumedDefault = await request('topics/open', { topicId: created.topicId })
  assert.deepEqual(resumedDefault, {
    topicId: created.topicId,
    name: 'Linear Algebra',
    sessionId: firstSessionId,
    created: false,
  })

  const resumedExplicit = await request('topics/open', { topicId: created.topicId, mode: 'resume' })
  assert.equal(resumedExplicit.sessionId, firstSessionId)
  assert.equal(resumedExplicit.created, false)

  const fresh = await request('topics/open', {
    topicId: created.topicId, mode: 'fresh', requestId: 'fresh-req-1',
  })
  assert.equal(fresh.topicId, created.topicId)
  assert.equal(fresh.created, true)
  assert.notEqual(fresh.sessionId, firstSessionId)
  assert.ok(sessions.has(fresh.sessionId))

  // Idempotent retry with same requestId returns the same fresh session; mismatched mode is 400.
  const freshRetry = await request('topics/open', {
    topicId: created.topicId, mode: 'fresh', requestId: 'fresh-req-1',
  })
  assert.deepEqual(freshRetry, fresh)
  await request('topics/open', {
    topicId: created.topicId, mode: 'resume', requestId: 'fresh-req-1',
  }, { status: 400, code: 'INVALID_REQUEST' })

  // Subsequent resume now points to the newer session, while .learn/ data and summary remain unchanged.
  const resumedAfterFresh = await request('topics/open', { topicId: created.topicId, mode: 'resume' })
  assert.equal(resumedAfterFresh.sessionId, fresh.sessionId)
  assert.equal(resumedAfterFresh.created, false)

  const afterSummary = (await request('topics/list', {})).topics[0]
  assert.deepEqual(afterSummary, beforeSummary)
})

test('topics/create rejects >155 char requestId before creating when open is true and mapTopicError ignores unrelated not-found text', async t => {
  const { request, services } = await createHarness(t)
  const longReqId = 'r'.repeat(156)
  await request('topics/create', { name: 'Too Long Req', open: true, requestId: longReqId }, {
    status: 400, code: 'INVALID_REQUEST',
  })
  assert.deepEqual((await request('topics/list', {})).topics, [])

  const realTopics = services.learningTopics
  services.learningTopics = {
    ...realTopics,
    open() { throw new Error('temporary file not found on disk') },
  }
  try {
    await request('topics/open', { topicId: '11111111-1111-1111-1111-111111111111', mode: 'resume' }, {
      status: 503, code: 'STORE_UNAVAILABLE',
    })
  } finally {
    services.learningTopics = realTopics
  }
})

test('topics/open returns 410 SESSION_UNAVAILABLE for a completed requestId whose session is no longer valid and recovers with a new requestId', async t => {
  const { request, archives, sessions } = await createHarness(t)
  const created = await request('topics/create', { name: 'Calculus' })
  const opened = await request('topics/open', {
    topicId: created.topicId, mode: 'resume', requestId: 'stale-req-1',
  })
  assert.equal(opened.sessionId, created.sessionId)

  // Archive the session so lookup() returns 'invalid' for the completed receipt.
  archives.push(created.sessionId)
  const err = await request('topics/open', {
    topicId: created.topicId, mode: 'resume', requestId: 'stale-req-1',
  }, { status: 410, code: 'SESSION_UNAVAILABLE' })
  assert.match(err.message, /no longer available/i)

  // A new requestId recovers by opening a fresh session.
  const recovered = await request('topics/open', {
    topicId: created.topicId, mode: 'resume', requestId: 'fresh-req-2',
  })
  assert.equal(recovered.created, true)
  assert.notEqual(recovered.sessionId, created.sessionId)
  assert.ok(sessions.has(recovered.sessionId))
})

