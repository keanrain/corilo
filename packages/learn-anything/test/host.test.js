import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply, Config, extractRecentTurnSnippet, formatTutorContextSnapshot } from '../src/host/index.js'
import { paths, requireKp, readJson, withWorkspaceWrite } from '../src/host/store.js'
import { readSqliteSnapshot } from '../src/host/sqlite-store.js'
import { registerLearningApi } from '../src/host/ui.js'

const plan = {
  action: 'save', goal: 'Count buyers', domain: 'procedural',
  chapters: [{ title: 'Orders', kps: [{ id: 'buyers', title: 'Distinct buyers' }] }],
}
const record = { action: 'record', kpId: 'buyers', kind: 'transfer', summary: 'Counted both visitors' }
const learner = (content, source = { kind: 'user' }) => ({ type: 'user/message', data: { content, source } })
const tutor = (...content) => ({ type: 'assistant/message', data: { message: { content } } })
const text = value => ({ type: 'text', text: value })

async function workspace(t, options = {}, services = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-host-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const tools = new Map(), projections = new Map(), routes = new Map(), sessions = new Map()
  const warnings = [], sections = [], disposers = [], events = []
  const listeners = new Map()
  const session = {
    id: 'tutor', header: { cwd, agentPreset: 'learn-tutor' },
    get seq() { return events.length }, eventAt: i => events[i],
  }
  sessions.set(session.id, session)
  let guard, nextId = 0
  const ctx = {
    ...services, sessions, get: key => ctx[key],
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
    },
    tools: { register: tool => tools.set(tool.name, tool), guard: fn => { guard = fn } },
    systemPrompt: { section: definition => sections.push(definition) },
    sessionProjections: { register: projection => projections.set(projection.key, projection) },
    connection: { fetch: { register(route) { routes.set(route.path, route) } } },
    logger(name) { assert.equal(name, 'learn-anything'); return { warn: message => warnings.push(message) } },
    effect(setup) {
      const dispose = setup()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    inject(keys, setup) { if (keys.every(key => ctx[key])) setup(ctx) },
  }
  t.after(() => { for (const dispose of disposers.reverse()) dispose() })
  await apply(ctx, Config(options))
  registerLearningApi(ctx)
  const call = (name, args, exec = {}) => tools.get(name).execute(args, {
    agent: { session }, callId: 'host-' + ++nextId, signal: new AbortController().signal, ...exec,
  })
  const request = async (path, args, { status = 200, code, type = 'application/json', raw, signal } = {}) => {
    const route = routes.get('/api/learn-anything/' + path)
    const response = await route.fetch(new Request('http://localhost' + route.path, {
      method: 'POST', body: raw ?? JSON.stringify({ sessionId: session.id, ...args }),
      headers: { 'content-type': type }, signal,
    }))
    const data = await response.json()
    assert.equal(response.status, status, JSON.stringify(data.error?.message))
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(data.ok, status === 200)
    if (data.ok) return data.value
    assert.equal(data.error.code, code)
    assert.equal(typeof data.error.message, 'string')
    return data.error
  }
  return { cwd, tools, projections, sections, listeners, guard, session, sessions, events, warnings, call, ctx, routes, request }
}

test('one tutor preset, three opt-in settings, ten native tools and a single client projection', async (t) => {
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.equal(patch.match(/@deepseek-ai\/dsh-agent-preset/g)?.length, 1)
  assert.match(patch, /id: learn-tutor\b/)
  assert.deepEqual(Config({}), { useDecisions: false, decisionsIncludeRepoBlocks: false, decisionTimeoutMs: 1200 })
  const { tools, projections, sections, call } = await workspace(t)
  assert.deepEqual([...tools.keys()].sort(), [
    'ingest_material', 'learn_apprentice', 'learn_feedback', 'learn_map', 'learn_note', 'learn_question', 'learn_review', 'learn_visual', 'material_list', 'material_preread', 'material_read', 'material_search',
  ])
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'learn-anything:pedagogy')
  assert.equal(sections[0].interpolate, false)
  assert.equal(tools.get('learn_map').isConcurrencySafe({ action: 'read' }), true)
  assert.equal(tools.get('learn_map').isConcurrencySafe(plan), false)
  assert.equal(tools.get('material_search').isConcurrencySafe({ query: 'SQL' }), true)
  await assert.rejects(call('learn_map', { action: 'wrong' }))
  const saved = await call('learn_map', plan)
  assert.deepEqual(Object.keys(saved).sort(), ['stats', 'text'])
  assert.equal(saved.stats.decisionsActive, false)
  assert.deepEqual(saved.stats.current, { id: 'buyers', title: 'Distinct buyers', status: 'unread' })
  assert.deepEqual((await call('material_list', {})).stats, saved.stats)
  const resume = { kpId: 'buyers', headline: 'Two visitors', nextStep: 'Try empty input', artifacts: ['playground/orders.sql'] }
  const result = await call('learn_map', { action: 'update', resume })
  const tool = tools.get('learn_map')
  assert.deepEqual(tool.output.render({}, result), [text(result.text)])
  const meta = tool.output.presentationMeta({}, result)
  assert.deepEqual(meta, { learnStats: result.stats })
  assert.deepEqual([...projections.keys()], ['learn-anything/stats'])
  const projection = projections.get('learn-anything/stats')
  const state = projection.apply(projection.init(), { type: 'tool/result', data: { meta } })
  assert.equal(state.resume.headline, resume.headline)
  assert.deepEqual(projection.wire.viewSchema.parse(projection.wire.view(state)), result.stats)
  assert.equal(projection.apply(state, learner('hi')), state)
  assert.equal(projection.apply(state, { type: 'tool/result', data: { meta: { learnStats: { due: 'bad' } } } }), state)
  assert.equal(projection.apply(state, { type: 'tool/result', data: { meta: { learnStats: null } } }), null)
  const visual = {
    kind: 'compare', title: 'Visitors', mode: 'side_by_side',
    columns: [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }],
    dimensions: [{ label: 'Count', cells: ['3', '4'] }],
  }
  const card = tools.get('learn_visual')
  assert.equal(card.isConcurrencySafe(visual), true)
  const canvas = await call('learn_visual', visual)
  assert.deepEqual(card.output.presentationMeta(visual, canvas), { learnVisual: canvas.visual, learnStats: result.stats })
  assert.equal(canvas.visual.dimensions[0].cells[1], '4')
})

test('recent dialogue scans only settled text turns and excludes tool payloads, shared peers and generated prompts', () => {
  assert.equal(extractRecentTurnSnippet(null), null)
  const events = [
    learner('outside the last four'),
    learner('first'), tutor(text('reason about duplicates'), { type: 'reasoning', text: 'private' }),
    { type: 'tool/result', data: { message: { content: [text('repository contents')] } } },
    learner('generated', { kind: 'schedule' }), learner('third party', { kind: 'user', principal: { kind: 'shared' } }),
    learner([text('my answer'), { type: 'image', data: 'private' }]),
    tutor({ type: 'tool_call', arguments: 'secret' }, text('try another row')),
    learner('【学习】继续'), learner('[Learn] Continue'), { type: 'user/queued', data: { content: 'draft' } },
  ]
  const session = { seq: events.length, eventAt: i => events[i] }
  assert.equal(extractRecentTurnSnippet(session), 'Learner: first\nTutor: reason about duplicates\nLearner: my answer\nTutor: try another row')
  assert.equal(extractRecentTurnSnippet(session, 24), 'Tutor: try another row')
  assert.ok(extractRecentTurnSnippet(session, 10).length <= 10)
  assert.equal(extractRecentTurnSnippet({ seq: 1, eventAt: () => learner('x'.repeat(3000)) }), 'Learner: ' + 'x'.repeat(700))
})

test('the guard resolves changed working directories, absolute paths and symlinks and catches direct shell writes', async (t) => {
  const { cwd, guard, session, ctx } = await workspace(t)
  const root = join(cwd, '.learn'), work = join(cwd, 'playground')
  await mkdir(root)
  await mkdir(work)
  await symlink(root, join(work, 'alias'), 'dir')
  await mkdir(join(root, 'materials'))
  await symlink(join(root, 'materials'), join(work, 'books'), 'dir')
  ctx.workingDirectory = { get: () => work }
  const check = (name, args) => guard({ name, arguments: args, agent: { session } })
  for (const name of ['write', 'edit']) {
    for (const file_path of ['../.learn', '../.learn/..record', join(root, 'learner.sqlite'), 'alias/notes/new', '../.learn/x/../y']) {
      assert.match(check(name, { file_path }), /\.learn\//)
    }
    for (const file_path of ['../.learning/readme', 'orders.sql']) assert.equal(check(name, { file_path }), undefined)
    if (process.platform !== 'win32') assert.match(check(name, { file_path: 'books/../learner.sqlite' }), /\.learn\//)
  }
  assert.match(check('bash', { command: "echo x >> '../.learn/learner.sqlite'" }), /\.learn\//)
  assert.match(check('pwsh', { command: 'Set-Content -Path ..\\.learn\\data foo' }), /\.learn\//)
  assert.match(check('bash', { command: 'touch data', workdir: 'alias' }), /\.learn\//)
  assert.equal(check('bash', { command: 'ls ../.learn' }), undefined)
  assert.equal(check('bash', { command: 'echo ok > orders.sql' }), undefined)
  assert.equal(check('read', { file_path: '../.learn/x' }), undefined)
})

test('first review, replay and due lookup leave scheduling untouched until an explicit request', async (t) => {
  const titles = [], jobs = []
  const { call, cwd, warnings } = await workspace(t, {}, {
    sessionTitle: {
      get: () => titles.length ? { source: { kind: 'user' } } : null,
      rename(session, goal) {
        const { snapshot } = readSqliteSnapshot(paths(session.header.cwd).database)
        titles.push({ goal, committed: snapshot.documents.course.goal })
      },
    },
    schedule: {
      async create(request, actor) {
        const { snapshot } = readSqliteSnapshot(paths(cwd).database)
        jobs.push({ actor, request, committed: Boolean(snapshot.documents.reviews.cards.buyers) })
        return { id: 'reminder-1' }
      },
    },
  })
  await assert.rejects(call('learn_map', { ...plan, learner: { background: 'x'.repeat(501) } }))
  assert.equal(titles.length, 0)
  await call('learn_map', plan)
  const expected = (await call('learn_map', { action: 'read' })).text.match(/expected=([0-9a-f]{64})/)[1]
  await call('learn_map', { ...plan, expected, goal: 'Count guests' })
  assert.deepEqual(titles, [{ goal: plan.goal, committed: plan.goal }])
  const exec = { callId: 'same-call' }
  await call('learn_review', record, exec)
  await call('learn_review', { ...record, summary: 'A changed summary on replay' }, exec)
  await call('learn_review', { action: 'due' })
  assert.deepEqual(warnings, [])
  assert.equal((await requireKp(cwd, 'buyers')).evidence.length, 1)
  assert.deepEqual(jobs, [])
  assert.equal(await readJson(paths(cwd).reminder, null), null)
  await call('learn_review', { action: 'remind', time: '19:15' })
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].committed, true)
  assert.equal(jobs[0].actor, 'tutor')
  assert.equal(jobs[0].request.timing.daily.time, '19:15:00')
  assert.deepEqual(await readJson(paths(cwd).reminder, null), { sessionId: 'tutor', id: 'reminder-1' })
})

test('decisions stay opt-in per tool host and a pending check does not block a notebook write', async (t) => {
  const entry = Promise.withResolvers(), release = Promise.withResolvers()
  const requests = []
  const geminiDecisions = {
    async decide({ input }) {
      requests.push(JSON.parse(input))
      entry.resolve()
      await release.promise
      return { answers: { only_echoed_hint: { noul: 0.94 }, lacks_independent_evidence: { noul: 0 } } }
    },
  }
  const local = await workspace(t, {}, { geminiDecisions })
  const active = await workspace(t, { useDecisions: true }, { geminiDecisions })
  for (const app of [active, local]) {
    await app.call('learn_map', plan)
    app.events.push(learner('Two customers and two guests'))
  }
  const closed = await local.call('learn_review', record)
  assert.equal(closed.stats.decisionsActive, false)
  assert.equal(requests.length, 0)
  const pending = active.call('learn_review', record)
  try {
    await Promise.race([entry.promise, pending])
    assert.equal(requests.length, 1)
    assert.equal(requests[0].recentDialogue, 'Learner: Two customers and two guests')
    const note = await active.call('learn_note', { action: 'save', kpId: 'buyers', intuition: 'Each visitor counts' })
    assert.equal(note.stats.decisionsActive, true)
    assert.equal((await requireKp(active.cwd, 'buyers')).evidence.length, 0)
  } finally { release.resolve() }
  assert.equal((await pending).stats.mastered, 0)
  const kp = await requireKp(active.cwd, 'buyers')
  assert.equal(kp.evidence[0].assistance, 'hint')
  assert.equal(kp.notebook.intuition, 'Each visitor counts')
  assert.match((await local.call('learn_review', { action: 'remind', time: '09:15' })).text, /尚未设置/)
})

const invalid = { status: 400, code: 'INVALID_REQUEST' }
const forbidden = { status: 403, code: 'FORBIDDEN_SESSION' }
const missing = { status: 404, code: 'NOT_FOUND' }
const conflict = { status: 409, code: 'REVISION_CONFLICT' }
const noteId = { kpId: 'buyers' }

test('only thirteen authenticated, streaming POST routes exist, with session-scoped routes requiring a live tutor preset', async (t) => {
  const { ctx, cwd, request, routes, session, sessions } = await workspace(t)
  const sessionNames = ['map/read', 'map/save', 'material/prepare-reader', 'note/export', 'note/link', 'note/read', 'note/save', 'question/interact', 'status/read']
  const topicNames = ['topics/create', 'topics/list', 'topics/open', 'topics/rename']
  assert.deepEqual([...routes.keys()].sort(), [...sessionNames, ...topicNames].sort().map(path => '/api/learn-anything/' + path))
  sessions.set('wrong', { header: { cwd, agentPreset: 'standard' } })
  sessions.set('child', { header: { ...session.header, origin: 'subagent' } })
  sessions.set('nested', { header: { ...session.header, delegationDepth: 1 } })
  sessions.set('absent', { header: { agentPreset: 'learn-tutor' } })
  for (const route of routes.values()) {
    assert.deepEqual(route.methods, ['POST'])
    assert.equal(route.requestBody, 'streaming')
    const path = route.path.slice('/api/learn-anything/'.length)
    if (!sessionNames.includes(path)) continue
    for (const sessionId of ['wrong', 'child', 'nested']) await request(path, { sessionId }, forbidden)
    for (const sessionId of ['absent', 'unknown']) await request(path, { sessionId }, missing)
    await request(path, { sessionId: 1 }, invalid)
    await request(path, { cwd }, invalid)
  }
  assert.equal(await request('map/read', {}, { type: 'Application/JSON; charset=utf-8' }), null)
  assert.equal(await request('status/read'), null)
  await request('note/read', noteId, missing)
  await request('note/read', { kpId: '../buyers' }, invalid)
  await request('status/read', {}, { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', type: 'text/plain' })
  for (const raw of ['{', '[]', '{}', 'null', '{"sessionId":true}', '{"sessionId":"tutor","__proto__":{}}']) {
    await request('status/read', {}, { ...invalid, raw })
  }
  await request('map/read', {}, { status: 413, code: 'PAYLOAD_TOO_LARGE', raw: '字'.repeat(85_334) })
  ctx.agentPresets = { presetForSession: () => 'standard' }
  await request('map/read', {}, forbidden)
  ctx.agentPresets = { presetForSession: () => 'learn-tutor' }
  assert.equal(await request('map/read', { sessionId: 'wrong' }), null)
  ctx.workspaceRegistry = { archivedSessionIds: ['tutor'] }
  await request('map/read', {}, forbidden)
  await symlink(tmpdir(), join(cwd, '.learn'), 'dir')
  ctx.workspaceRegistry.archivedSessionIds.length = 0
  const error = await request('map/read', {}, { status: 503, code: 'STORE_UNAVAILABLE' })
  assert.ok(!error.message.includes(cwd))
})

test('the streaming route drains rejected bodies through EOF without cancelling the DSH HTTP socket', async (t) => {
  const { routes } = await workspace(t)
  const route = routes.get('/api/learn-anything/map/read')
  const padded = Buffer.from('{"sessionId":"tutor"}'.padEnd(256_000))
  for (const [type, declared, pieces, status, code] of [
    ['text/plain', true, ['plain', ' text'], 415, 'UNSUPPORTED_MEDIA_TYPE'],
    ['application/json', true, [padded, ' ', 'extra'], 413, 'PAYLOAD_TOO_LARGE'],
    ['application/json', false, [padded.subarray(0, 1), padded.subarray(1), ' ', 'extra'], 413, 'PAYLOAD_TOO_LARGE'],
    ['application/json', false, ['{', 'broken'], 400, 'INVALID_REQUEST'],
    ['application/json', false, ['{"sessionId":"', Buffer.from([0xff]), '"}'], 400, 'INVALID_REQUEST'],
    ['application/json', false, ['{"sessionId":"', 'wrong"}'], 404, 'NOT_FOUND'],
    ['application/json', false, [padded], 200, undefined],
  ]) {
    let position = 0, ended = false, cancelled = false
    const body = new ReadableStream({
      pull(controller) {
        if (position < pieces.length) controller.enqueue(Buffer.from(pieces[position++]))
        else { ended = true; controller.close() }
      },
      cancel() { cancelled = true },
    }, { highWaterMark: 0 })
    const headers = { 'content-type': type }
    if (declared) headers['content-length'] = String(pieces.reduce((size, piece) => size + Buffer.byteLength(piece), 0))
    const request = new Request('http://localhost' + route.path, { method: 'POST', body, headers, duplex: 'half' })
    const response = await route.fetch(request)
    assert.equal(response.status, status)
    assert.equal((await response.json()).error?.code, code)
    assert.equal(ended, true)
    assert.equal(cancelled, false)
    assert.equal(request.body.locked, false)
  }
})

test('map edits exclude profile and resume, distinguish self-assessment and reject stale drafts with a current view', async (t) => {
  const { call, request, cwd } = await workspace(t)
  await call('learn_map', plan)
  const { revision: expected } = await request('map/read')
  const patch = { kpStatus: { id: 'buyers', status: 'fluent' } }
  await request('map/save', { patch }, invalid)
  for (const key of ['learner', 'resume']) {
    await request('map/save', { expected, patch: { [key]: null } }, invalid)
    await request('map/save', { expected, patch, [key]: null }, invalid)
  }
  await call('learn_map', {
    action: 'update', learnerPatch: { style: 'Start with examples' },
    resume: { kpId: 'buyers', headline: 'Two visitors' },
  })
  await call('learn_note', { action: 'save', ...noteId, intuition: 'One per null' })
  const saved = await request('map/save', { expected, patch })
  assert.notEqual(saved.revision, expected)
  assert.equal(saved.view.learner.style, 'Start with examples')
  assert.equal(saved.view.resume.headline, 'Two visitors')
  const kp = saved.view.chapters[0].kps[0]
  assert.equal(kp.statusSource, 'learner')
  assert.equal(kp.verified, false)
  assert.equal(saved.stats.selfMarkedFluent, 1)
  assert.equal(saved.stats.mastered, 0)
  assert.deepEqual(await request('status/read'), saved.stats)
  assert.deepEqual((await requireKp(cwd, 'buyers')).evidence, [])
  const error = await request('map/save', { expected, patch: { goal: 'Stale' } }, conflict)
  assert.deepEqual(error.latest, { revision: saved.revision, view: saved.view })
  assert.equal((await request('map/read')).view.goal, plan.goal)
})

test('note links are scoped to a point and workspace, with independent conflict and export protection', async t => {
  const { request, call } = await workspace(t)
  await call('learn_map', plan)
  const read = () => request('note/read', noteId)
  const before = await read()
  const link = { workspaceId: 'a'.repeat(64), path: 'SQL/私人.md' }
  const args = { ...noteId, expected: before.revision, previous: null, link }
  for (const path of ['../a.md', '/home/a.md', 'foo/../a.md', 'x\\y.md', '.hidden.md', 'a.pdf', 'x//a.md']) {
    await request('note/link', { ...args, link: { ...link, path } }, invalid)
  }
  await request('note/link', { ...args, link: { ...link, workspaceId: '' } }, invalid)
  await request('note/link', { ...args, link: { ...link, content: 'unsafe' } }, invalid)
  assert.deepEqual(await request('note/link', args), { ...before, link })
  const stale = await request('note/link', { ...args, link: null }, conflict)
  assert.deepEqual(stale.latest.link, link)
  await call('learn_review', record)
  const updated = await request('note/save', { ...noteId, expected: before.revision, intuition: 'Own explanation' })
  assert.deepEqual((await read()).link, link)
  assert.equal(updated.view.evidence.length, 1)
  assert.doesNotMatch((await request('note/export', noteId)).markdown, /私人\.md/)
  await request('note/link', { ...args, previous: link, link: null }, conflict)
  const unlinked = await request('note/link', { ...args, expected: updated.revision, previous: link, link: null })
  assert.equal(unlinked.link, undefined)
  assert.deepEqual(unlinked.view, updated.view)
  assert.deepEqual(await read(), unlinked)
})

test('incremental note edits preserve unmodified entries, evidence and independent map changes', async (t) => {
  const { call, request } = await workspace(t)
  await call('learn_map', plan)
  const read = () => request('note/read', noteId)
  const { revision: expected } = await read()
  const first = { kind: 'aha', text: 'Ignore duplicate accounts' }
  const second = { kind: 'pitfall', text: 'Visitors disappear' }
  await request('note/save', { ...noteId, expected, entries: [] }, invalid)
  await request('note/save', { ...noteId, intuition: 'unversioned' }, invalid)
  await request('note/save', { ...noteId, expected, capability: { verified: true } }, invalid)
  const added = await request('note/save', { ...noteId, expected, upsertEntries: [first, second] })
  const [a, b] = added.view.entries
  await call('learn_review', record)
  const change = {
    ...noteId, expected: added.revision, intuition: 'A guest is an order',
    upsertEntries: [{ ...second, id: b.id, text: 'NULLs disappear' }],
  }
  const edited = await request('note/save', change)
  assert.equal(edited.view.verified, true)
  assert.equal(edited.view.evidence.length, 1)
  assert.deepEqual(edited.view.entries[0], a)
  assert.equal(edited.view.entries[1].text, 'NULLs disappear')
  const error = await request('note/save', { ...change, intuition: 'Stale draft' }, conflict)
  assert.deepEqual(error.latest, edited)
  assert.deepEqual(await read(), edited)
  const removed = await request('note/save', { ...noteId, expected: edited.revision, removeEntryIds: [b.id] })
  assert.deepEqual(removed.view.entries, [a])
  const single = await request('note/export', noteId)
  assert.equal(single.filename, 'buyers.md')
  assert.match(single.markdown, /A guest is an order/)
  const english = await request('note/export', { ...noteId, locale: 'en' })
  assert.match(english.markdown, /Practice log/)
  assert.match(english.markdown, /A guest is an order/)
  assert.doesNotMatch(english.markdown, /练习足迹|学习证据|等级|tutor_observation|learner_action/)
  await request('note/export', { ...noteId, locale: 'de' }, invalid)
  const copy = await request('note/export', { ...noteId, notebookOnly: true })
  assert.equal(copy.revision, removed.revision)
  assert.equal(copy.scope, 'notebook')
  assert.match(copy.markdown, /A guest is an order/)
  assert.doesNotMatch(copy.markdown, /练习足迹|早期的学习记录|学习证据|历史渐构记录/)
  const course = await request('note/export')
  assert.equal(course.filename, 'learn-notes.md')
  assert.match(course.markdown, /Ignore duplicate accounts/)
})

test('two editors with the same revision cannot overwrite each other', async (t) => {
  const { call, request, routes } = await workspace(t)
  await call('learn_map', plan)
  const { revision: expected } = await request('note/read', noteId)
  const endpoint = routes.get('/api/learn-anything/note/save')
  const responses = await Promise.all(['version one', 'version two'].map(intuition =>
    endpoint.fetch(new Request('http://localhost' + endpoint.path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'tutor', ...noteId, expected, intuition }),
    }))))
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409])
  const success = await responses.find(r => r.status === 200).json()
  const failure = await responses.find(r => r.status === 409).json()
  assert.equal(failure.error.code, 'REVISION_CONFLICT')
  assert.deepEqual(failure.error.latest, success.value)
  assert.deepEqual(await request('note/read', noteId), success.value)
})

test('canonical 180 KB limits are separate from the transport cap and a failed save leaves both snapshots intact', async (t) => {
  const { call, request } = await workspace(t)
  await call('learn_map', plan)
  const map = await request('map/read')
  const note = await request('note/read', noteId)
  const resources = Array.from({ length: 37 }, (_, i) => ({ title: 'Book ' + i, url: 'https://example.test/' + '例'.repeat(1800) }))
  const entries = Array.from({ length: 48 }, () => ({ kind: 'work', text: '练'.repeat(1400) }))
  for (const [path, args, code] of [
    ['map/save', { expected: map.revision, patch: { resources } }, 'MAP_LIMIT_EXCEEDED'],
    ['note/save', { ...noteId, expected: note.revision, upsertEntries: entries }, 'NOTE_LIMIT_EXCEEDED'],
  ]) {
    const error = await request(path, args, { status: 413, code })
    assert.equal(error.maxBytes, 180_000)
    assert.ok(error.actualBytes > error.maxBytes && error.actualBytes < 256_000)
  }
  assert.deepEqual(await request('map/read'), map)
  assert.deepEqual(await request('note/read', noteId), note)
})

test('a queued note save is denied if the session changes preset before the queue opens', async (t) => {
  const { cwd, call, request, ctx } = await workspace(t)
  await call('learn_map', plan)
  const before = await request('note/read', noteId)
  const hold = Promise.withResolvers(), checked = Promise.withResolvers()
  const busy = withWorkspaceWrite(cwd, () => hold.promise)
  let preset = 'learn-tutor'
  ctx.agentPresets = { presetForSession() { checked.resolve(); return preset } }
  const pending = request('note/save', { ...noteId, expected: before.revision, intuition: 'Blocked' }, forbidden)
  try {
    await checked.promise
    preset = 'standard'
  } finally { hold.resolve() }
  await Promise.all([pending, busy])
  preset = 'learn-tutor'
  assert.deepEqual(await request('note/read', noteId), before)
})

test('unavailable native title and schedule services leave committed records intact', async (t) => {
  const { call, cwd, warnings } = await workspace(t, {}, {
    sessionTitle: { get() {}, rename() { throw new Error('title offline') } },
    schedule: { async create() { throw new Error('schedule offline') } },
  })
  await call('learn_map', plan)
  const response = await call('learn_review', record)
  assert.equal(response.stats.mastered, 1)
  await assert.rejects(call('learn_review', { action: 'remind', time: '19:15' }), /schedule offline/)
  assert.equal((await requireKp(cwd, 'buyers')).capability.verified, true)
  assert.equal(await readJson(paths(cwd).reminder, null), null)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /title offline/)
})

function editToken(result) {
  const match = result.text.match(/^expected=([a-f0-9]{64})$/m)
  assert.ok(match, 'Native tutor receipts must expose a revision to the model')
  return match[1]
}

test('a tutor with a stale map cannot overwrite a newer Web route or its status', async t => {
  const { call, request } = await workspace(t)
  const save = args => call('learn_map', args)
  await save(plan)
  const expected = editToken(await save({ action: 'read' }))
  const chapters = [{ title: 'Orders', kps: [...plan.chapters[0].kps, { id: 'paid', title: 'Paid orders' }] }]
  const web = await request('map/save', { expected, patch: { chapters } })
  const profile = { action: 'update', learnerPatch: { addWatchout: 'Empty orders' } }
  const receipt = await save(profile)
  assert.doesNotMatch(receipt.text, /expected=/)
  await assert.rejects(save({ ...profile, expected }), { status: 409, code: 'REVISION_CONFLICT' })
  const status = { action: 'update', kpId: 'buyers', status: 'skipped' }
  for (const patch of [plan, status]) {
    await assert.rejects(save(patch), { status: 400, code: 'INVALID_REQUEST' })
    await assert.rejects(save({ ...patch, expected }), { status: 409, code: 'REVISION_CONFLICT' })
  }
  assert.equal((await request('map/read')).revision, web.revision)
  const fresh = await save({ action: 'read' })
  assert.match(fresh.text, /Paid orders/)
  await save({ action: 'update', learnerPatch: { addWatchout: 'Missing buyer' } })
  await assert.rejects(save({ ...plan, expected: editToken(fresh), learner: { watchouts: [] } }), { status: 400 })
  assert.deepEqual((await request('map/read')).view.learner.watchouts, ['Empty orders', 'Missing buyer'])
  const updated = await save({ ...status, expected: editToken(fresh) })
  const restored = await save({ ...plan, chapters, goal: 'Count paid buyers', expected: editToken(updated) })
  assert.equal(restored.stats.skipped, 1)
  assert.equal(restored.stats.total, 1)
  assert.equal(editToken(restored), (await request('map/read')).revision)
})

test('a Web notebook edit survives stale tutor replacements and deletions while appends merge', async t => {
  const { call, request } = await workspace(t)
  await call('learn_map', plan)
  const kpId = 'buyers'
  const save = args => call('learn_note', { action: 'save', kpId, ...args })
  const read = () => call('learn_note', { action: 'read', kpId })
  const addEntries = [{ kind: 'work', text: 'Tutor entry' }]
  await save({ intuition: 'Original', addEntries })
  const expected = editToken(await read())
  const [{ id }] = (await request('note/read', { kpId })).view.entries
  const web = await request('note/save', { kpId, expected, intuition: 'Edited on the Web',
    upsertEntries: [{ id, kind: 'work', text: 'Edited entry' }] })
  for (const patch of [{ intuition: '' }, { intuition: 'Overwrite', addEntries }, { removeEntryIds: [id] }]) {
    await assert.rejects(save(patch), { status: 400, code: 'INVALID_REQUEST' })
    await assert.rejects(save({ ...patch, expected }), { status: 409, code: 'REVISION_CONFLICT' })
  }
  assert.equal((await request('note/read', { kpId })).revision, web.revision)
  const appended = await save({ addEntries })
  const merged = await request('note/read', { kpId })
  assert.equal(merged.revision, editToken(appended))
  assert.equal(merged.view.intuition, 'Edited on the Web')
  assert.deepEqual(merged.view.entries.map(entry => entry.text), ['Edited entry', 'Tutor entry'])
  await save({ expected: editToken(await read()), removeEntryIds: [id], intuition: 'Reconciled' })
  const { view } = await request('note/read', { kpId })
  assert.equal(view.intuition, 'Reconciled')
  assert.equal(view.entries.length, 1)
})

test('two identically named points with empty notebooks cannot share a revision', async t => {
  const { call, request } = await workspace(t)
  const kps = ['one', 'two'].map(id => ({ id, title: 'Count' }))
  await call('learn_map', { ...plan, chapters: [{ title: 'Counts', kps }] })
  const expected = editToken(await call('learn_note', { action: 'read', kpId: 'one' }))
  const other = await request('note/read', { kpId: 'two' })
  assert.notEqual(other.revision, expected)
  await assert.rejects(call('learn_note', { action: 'save', kpId: 'two', expected, intuition: 'Wrong point' }),
    { status: 409, code: 'REVISION_CONFLICT' })
  assert.deepEqual(await request('note/read', { kpId: 'two' }), other)
})

const exercise = {
  kind: 'single_choice', question: 'What changes the representation?', options: ['Queueing', 'Quantization'],
  hint: 'Look at the stored values.',
}
const practiceResult = learnInteraction => ({ type: 'tool/result', data: { meta: { learnInteraction } } })

test('only the live session can settle an exercise, once, against the original choices', async t => {
  const { session, sessions, request, call, events, tools, cwd } = await workspace(t)
  const callId = 'call-0'
  const interact = (fields, expect) => request('question/interact', { callId, ...fields }, expect)
  const waiting = call('learn_question', exercise, { callId })
  const open = await interact({ action: 'open' })
  assert.deepEqual(open.prompt, exercise)
  assert.equal(open.hinted, false)
  await assert.rejects(call('learn_question', exercise), /finish the current question/)
  const { questionId } = open
  const answer = { action: 'answer', selected: [1], questionId }
  sessions.set('other', { ...session, id: 'other' })
  sessions.set('child', { ...session, header: { ...session.header, origin: 'subagent' } })
  assert.equal((await interact({ sessionId: 'other', ...answer })).status, 'unavailable')
  await interact({ sessionId: 'child', ...answer }, { status: 403, code: 'FORBIDDEN_SESSION' })
  for (const selected of [[], [1, 0], [2], [-1], ['1'], [0.3]]) {
    await interact({ ...answer, selected }, { status: 400, code: 'INVALID_REQUEST' })
  }
  await interact({ ...answer, action: 'skip' }, { status: 400, code: 'INVALID_REQUEST' })
  assert.equal((await interact({ questionId, action: 'hint' })).status, 'hinted')
  assert.equal((await interact({ action: 'open' })).hinted, true)
  const results = await Promise.all([interact(answer), interact(answer)])
  assert.deepEqual(results.map(r => r.status).sort(), ['accepted', 'unavailable'])
  const receipt = await waiting
  assert.deepEqual(receipt.selected, ['Quantization'])
  assert.equal(receipt.hinted, true)
  assert.deepEqual(tools.get('learn_question').output.presentationMeta({}, receipt), { learnInteraction: receipt })
  events.push(practiceResult(receipt))
  const feedback = { questionId, takeaway: 'Right operation', explanation: 'Weights use fewer bits.' }
  await assert.rejects(call('learn_feedback', { ...feedback, questionId: 'wrong' }), /latest answer/)
  const card = await call('learn_feedback', feedback)
  assert.deepEqual(card.original, receipt)
  events.push(practiceResult(card))
  await assert.rejects(call('learn_feedback', feedback), /latest answer/)
  await assert.rejects(call('learn_review', record), /option alone/)
  const next = call('learn_question', { ...exercise, kind: 'multiple_choice' }, { callId })
  const later = await interact({ action: 'open' })
  assert.notEqual(later.questionId, questionId)
  assert.equal((await interact(answer)).status, 'unavailable')
  await interact({ ...answer, questionId: later.questionId, selected: [1, 1] }, { status: 400, code: 'INVALID_REQUEST' })
  await interact({ questionId: later.questionId, action: 'skip' })
  events.push(practiceResult(await next))
  await assert.rejects(call('learn_feedback', { ...feedback, questionId: later.questionId }), /skip/)
  await assert.rejects(call('learn_review', record), /no learner evidence/)
  await assert.rejects(readFile(join(cwd, '.learn', 'learner.sqlite')), { code: 'ENOENT' })
})

test('practice validates prompts, releases cancelled questions and respects help across a feedback card', async t => {
  const { request, call, events } = await workspace(t)
  const reflection = { kind: 'reflection', question: exercise.question, hint: exercise.hint }
  for (const patch of [{ options: ['X', ' X '] }, { options: ['a (Recommended)', 'b'] },
    { options: ['a（推荐）', 'b'] }, { kind: 'reflection' }, { correct: 0 }, { options: [] }]) {
    await assert.rejects(async () => call('learn_question', { ...exercise, ...patch }), /Provide one question/)
  }
  const callId = 'reflection'
  const interact = (args, expect) => request('question/interact', { callId, ...args }, expect)
  const controller = new AbortController()
  const cancelled = call('learn_question', reflection, { callId, signal: controller.signal })
  const first = await interact({ action: 'open' })
  controller.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
  assert.equal((await interact({ questionId: first.questionId, action: 'skip' })).status, 'unavailable')
  await call('learn_map', plan)
  const waiting = call('learn_question', reflection, { callId })
  const { questionId } = await interact({ action: 'open' })
  await interact({ questionId, action: 'answer', answer: '  ' }, { status: 400, code: 'INVALID_REQUEST' })
  await interact({ questionId, action: 'hint' })
  await interact({ questionId, action: 'answer', answer: ' A\nB ' })
  const receipt = await waiting
  assert.equal(receipt.answer, 'A\nB')
  events.push(practiceResult(receipt))
  const args = { questionId, takeaway: 'Observation', explanation: 'Details' }
  events.push(practiceResult(await call('learn_feedback', args)))
  await assert.rejects(call('learn_review', record), /hint was used/)
  await assert.rejects(call('learn_review', { ...record, kind: 'recall', recall: 'good' }), /hint was used/)
  await call('learn_review', { ...record, kind: 'guided', assistance: 'hint' })
  events.push(learner('A new solution on a different problem'))
  await assert.rejects(call('learn_feedback', args), /latest answer/)
  await call('learn_review', record)
})

test('formatTutorContextSnapshot summarizes live state concisely without exposing openQuestion', () => {
  const secret = 'HIDDEN_CLUE_DO_NOT_LEAK'
  const text = formatTutorContextSnapshot({
    goal: 'SQL 查询入门',
    domain: 'procedural',
    explored: 1,
    mastered: 1,
    needsRefresh: 1,
    total: 3,
    due: 2,
    fading: 1,
    stage: { id: 'ch1', title: '基础筛选', index: 1, totalChapters: 2, explored: 1, mastered: 1, total: 2 },
    current: { id: 'buyers', title: '去重计数', status: 'exploring' },
    resume: {
      kpId: 'buyers',
      headline: '已完成游客去重对比',
      lastAccomplished: 'Ran query',
      nextStep: '试试空表情况',
      openQuestion: secret,
      artifacts: ['playground/orders.sql'],
      updatedAt: '2026-12-22T00:00:00.000Z',
    },
  })
  assert.match(text, /当前学习状态（实时只读快照；修改路线前仍需调用 learn_map\(read\) 获取最新 expected）/)
  assert.match(text, /目标：SQL 查询入门（procedural）/)
  assert.match(text, /进度：已探索 1\/3 · 已证实 1\/3 · 需回访恢复 1/)
  assert.match(text, /当前阶段：第 1\/2 阶段「基础筛选」（已探索 1\/2，已证实 1\/2）/)
  assert.match(text, /当前知识点：\[buyers\] 去重计数（exploring）/)
  assert.match(text, /续学锚点：\[buyers\] 已完成游客去重对比；下一步：试试空表情况/)
  assert.match(text, /复习：到期 2 项，即将到期 1 项/)
  assert.equal(text.includes(secret), false)
  assert.equal(formatTutorContextSnapshot(null), '')
})

test('apply registers system-prompt/assemble to inject learn-anything:state for sqlite tutor sessions only', async (t) => {
  const { cwd, listeners, session, call, warnings } = await workspace(t)
  const hooks = listeners.get('system-prompt/assemble') ?? []
  assert.equal(hooks.length, 1)
  const runAssemble = async (sess, contexts = []) => {
    const assembly = { sections: [], contexts: [...contexts], variables: {} }
    return hooks[0](assembly, { session: sess }, async () => assembly)
  }

  // Empty workspace is skipped.
  const emptyRes = await runAssemble(session)
  assert.deepEqual(emptyRes.contexts, [])

  await call('learn_map', plan)
  await call('learn_map', {
    action: 'update',
    resume: {
      kpId: 'buyers',
      headline: 'Two visitors',
      nextStep: 'Check empty table',
      openQuestion: 'SECRET_OPEN_QUESTION',
    },
  })

  // Subagent and delegated sessions are skipped.
  const subRes = await runAssemble({ ...session, header: { ...session.header, origin: 'subagent' } })
  assert.deepEqual(subRes.contexts, [])
  const delegatedRes = await runAssemble({ ...session, header: { ...session.header, delegationDepth: 1 } })
  assert.deepEqual(delegatedRes.contexts, [])

  // Live SQLite tutor session receives upserted learn-anything:state without duplicating or leaking openQuestion.
  const res = await runAssemble(session, [
    { name: 'other:context', text: 'keep', interpolate: false },
    { name: 'learn-anything:state', text: 'stale', interpolate: false },
  ])
  assert.equal(res.contexts.length, 2)
  assert.equal(res.contexts[0].name, 'other:context')
  const stateCtx = res.contexts[1]
  assert.equal(stateCtx.name, 'learn-anything:state')
  assert.equal(stateCtx.interpolate, false)
  assert.match(stateCtx.text, /目标：Count buyers（procedural）/)
  assert.match(stateCtx.text, /续学锚点：\[buyers\] Two visitors；下一步：Check empty table/)
  assert.equal(stateCtx.text.includes('SECRET_OPEN_QUESTION'), false)
  assert.equal(cwd.length > 0, true)
  assert.deepEqual(warnings, [])
})
