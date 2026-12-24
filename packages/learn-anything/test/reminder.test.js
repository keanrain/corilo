import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReminders, dailyAt, retargetReviewReminder, LEGACY_REMINDER_PROMPT, REMINDER_PROMPT, REMINDER_TITLE } from '../src/host/reminder.js'
import * as store from '../src/host/store.js'

/** In-memory stand-in for the dsh-schedule service, daily tasks only. */
function fakeSchedule() {
  const rows = []
  let n = 0
  return {
    rows,
    async create(req, sessionId) {
      assert.equal(req.timing.kind, 'daily')
      assert.deepEqual(req.target, { kind: 'session', sessionId })
      const r = { id: `s${++n}`, kind: 'daily', title: req.title, prompt: req.prompt, time: `${req.timing.daily.time}.000`, timeZone: req.timing.daily.time_zone, scheduledAt: '2026-10-21T12:00:00.000Z', target: req.target, status: 'active', updatedAt: '2026-10-20T00:00:00.000Z' }
      rows.push(r)
      return r
    },
    async catalog() { return rows.map((r) => ({ ...r })) },
    async edit({ id, action, expectedUpdatedAt, patch }, actorSessionId) {
      const idx = rows.findIndex((r) => r.id === id)
      if (idx === -1) return { id, code: 'schedule_not_found' }
      const row = rows[idx]
      assert.ok(actorSessionId)
      assert.equal(expectedUpdatedAt, row.updatedAt)
      if (action === 'delete') {
        rows.splice(idx, 1)
        return { id, deleted: true }
      }
      assert.equal(action, 'update')
      row.time = `${patch.timing.daily.time}.000`
      if (patch.prompt) row.prompt = patch.prompt
      row.status = patch.active ? 'active' : 'paused'
      return { ...row }
    },
  }
}

test('dailyAt validates and pads the time', () => {
  assert.deepEqual(dailyAt('07:30', 'Asia/Shanghai'), { time: '07:30:00', time_zone: 'Asia/Shanghai' })
  assert.throws(() => dailyAt('7:30', 'UTC'), /HH:MM/)
  assert.throws(() => dailyAt('24:00', 'UTC'), /HH:MM/)
})

test('one reminder per workspace, movable from any session through the Host task API', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-'))
  try {
    const schedule = fakeSchedule()
    const reminders = createReminders(schedule, { time: '20:00', timeZone: 'Asia/Shanghai' })
    assert.equal(await reminders.ensure(cwd, 'sess-a'), null, 'a legacy default time does not opt in')
    assert.equal(schedule.rows.length, 0)
    const first = await reminders.ensure(cwd, 'sess-a', '20:00')
    assert.equal(first.title, REMINDER_TITLE)
    assert.equal(first.time, '20:00:00.000')
    await reminders.ensure(cwd, 'sess-a')
    await reminders.ensure(cwd, 'sess-b')
    assert.equal(schedule.rows.length, 1, 'learning in another session does not stack reminders')

    const moved = await reminders.ensure(cwd, 'sess-b', '07:30')
    assert.equal(moved.time, '07:30:00.000')
    assert.equal(schedule.rows[0].target.sessionId, 'sess-a', 'editing keeps the delivery destination')
  } finally { await rm(cwd, { recursive: true, force: true }) }
})

test('lookups preserve paused, ended, and deleted reminders; an explicit time can restore them', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-'))
  try {
    const schedule = fakeSchedule()
    const reminders = createReminders(schedule, { time: '20:00', timeZone: 'Asia/Shanghai' })
    const first = await reminders.ensure(cwd, 'sess-a', '20:00')
    for (const status of ['paused', 'ended']) {
      schedule.rows[0].status = status
      const retained = await reminders.ensure(cwd, 'sess-b')
      assert.equal(retained.status, status)
      assert.equal(schedule.rows.length, 1)
      const restored = await reminders.ensure(cwd, 'sess-b', '07:30')
      assert.equal(restored.id, first.id)
      assert.equal(restored.status, 'active')
    }
    schedule.rows.length = 0
    assert.equal(await reminders.ensure(cwd, 'sess-b'), null, 'a deleted reminder is not recreated after an answer')
    assert.equal(schedule.rows.length, 0)
    const replacement = await reminders.ensure(cwd, 'sess-b', '08:00')
    assert.notEqual(replacement.id, first.id)
    assert.equal(replacement.target.sessionId, 'sess-b')
  } finally { await rm(cwd, { recursive: true, force: true }) }
})

test('a concurrent reminder edit fails without overwriting the task', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-'))
  try {
    const schedule = fakeSchedule()
    const reminders = createReminders(schedule, { time: '20:00', timeZone: 'UTC' })
    await reminders.ensure(cwd, 'sess-a', '20:00')
    schedule.edit = async () => ({ code: 'schedule_conflict' })
    await assert.rejects(reminders.ensure(cwd, 'sess-b', '07:30'), /schedule_conflict/)
    assert.equal(schedule.rows[0].time, '20:00:00.000')
  } finally { await rm(cwd, { recursive: true, force: true }) }
})

test('the reminder references learn_review and keeps the original prompt for recognition', () => {
  assert.match(REMINDER_PROMPT, /learn_review\(action="due"\)/)
  assert.match(REMINDER_PROMPT, /上次学习时间/)
  assert.doesNotMatch(REMINDER_PROMPT, /review_due/)
  assert.match(LEGACY_REMINDER_PROMPT, /review_due/)
})

const deferred = () => {
  let resolve
  const promise = new Promise((yes) => { resolve = yes })
  return { promise, resolve }
}
const nextTurn = () => new Promise((resolve) => setImmediate(resolve))
const defaults = { time: '20:00', timeZone: 'UTC' }
async function sqlWorkspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-reminder-queue-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await store.writeJson(store.paths(cwd).course, { goal: 'reminder queue', chapters: [] })
  return cwd
}

test('separate agent helpers share a workspace queue even with distinct service wrappers', async (t) => {
  const cwd = await sqlWorkspace(t)
  const schedule = fakeSchedule(), entered = deferred(), release = deferred()
  const create = schedule.create.bind(schedule)
  let creates = 0
  schedule.create = async (...args) => { creates++; entered.resolve(); await release.promise; return create(...args) }
  const first = createReminders({ ...schedule }, defaults).ensure(cwd, 'session-a', defaults.time)
  await entered.promise
  // Harness may expose a different scoped service object to each Agent.
  const second = createReminders({ ...schedule }, defaults).ensure(join(cwd, '.'), 'session-b', defaults.time)
  await nextTurn()
  const createsBeforeRelease = creates
  release.resolve()
  const [a, b] = await Promise.all([first, second])
  assert.equal(createsBeforeRelease, 1, 'the second helper must wait until the first binding is stored')
  assert.equal(schedule.rows.length, 1)
  assert.equal(a.id, b.id)
  assert.deepEqual(await store.readJson(store.paths(cwd).reminder, null), { sessionId: 'session-a', id: a.id })
})

test('a failed helper operation releases the shared queue for another agent', async (t) => {
  const cwd = await sqlWorkspace(t)
  const schedule = fakeSchedule(), entered = deferred(), release = deferred()
  const create = schedule.create.bind(schedule)
  let creates = 0
  schedule.create = async (...args) => {
    if (++creates === 1) { entered.resolve(); await release.promise; throw new Error('native schedule unavailable') }
    return create(...args)
  }
  const failed = createReminders(schedule, defaults).ensure(cwd, 'session-a', defaults.time)
  const rejected = assert.rejects(failed, /native schedule unavailable/)
  await entered.promise
  const after = createReminders({ ...schedule }, defaults).ensure(cwd, 'session-b', defaults.time)
  release.resolve()
  await rejected
  const record = await after
  assert.equal(creates, 2)
  assert.equal(schedule.rows.length, 1)
  assert.deepEqual(await store.readJson(store.paths(cwd).reminder, null), { sessionId: 'session-b', id: record.id })
})

test('a blocked workspace does not block reminder creation for another workspace', async (t) => {
  const firstWorkspace = await sqlWorkspace(t), secondWorkspace = await sqlWorkspace(t)
  const firstSchedule = fakeSchedule(), entered = deferred(), release = deferred()
  const create = firstSchedule.create.bind(firstSchedule)
  firstSchedule.create = async (...args) => { entered.resolve(); await release.promise; return create(...args) }
  const first = createReminders(firstSchedule, defaults).ensure(firstWorkspace, 'session-a', defaults.time)
  await entered.promise
  const secondSchedule = fakeSchedule()
  const second = createReminders(secondSchedule, defaults).ensure(secondWorkspace, 'session-b', defaults.time)
  let timeout
  try {
    const record = await Promise.race([
      second,
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('another workspace waited behind the blocked workspace')), 2000) }),
    ])
    assert.equal(secondSchedule.rows.length, 1)
    assert.equal(record.target.sessionId, 'session-b')
    assert.equal(firstSchedule.rows.length, 0, 'first workspace remains held while the second completes')
  } finally { clearTimeout(timeout); release.resolve(); await Promise.allSettled([first, second]) }
})


test('physical workspace and symlink alias share the queue and one persisted binding', async (t) => {
  const cwd = await sqlWorkspace(t)
  const parent = await mkdtemp(join(tmpdir(), 'learn-reminder-alias-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const alias = join(parent, 'linked-workspace')
  await symlink(cwd, alias, 'dir')
  const schedule = fakeSchedule(), entered = deferred(), release = deferred()
  const create = schedule.create.bind(schedule)
  let creates = 0
  schedule.create = async (...args) => { creates++; entered.resolve(); await release.promise; return create(...args) }
  const first = createReminders(schedule, defaults).ensure(cwd, 'session-a', defaults.time)
  await entered.promise
  const second = createReminders({ ...schedule }, defaults).ensure(alias, 'session-b', defaults.time)
  await nextTurn()
  release.resolve()
  const [a, b] = await Promise.all([first, second])
  assert.equal(creates, 1)
  assert.equal(schedule.rows.length, 1)
  assert.equal(a.id, b.id)
  assert.deepEqual(await store.readJson(store.paths(cwd).reminder, null), { sessionId: 'session-a', id: a.id })
  assert.deepEqual(await store.readJson(store.paths(alias).reminder, null), { sessionId: 'session-a', id: a.id })
})

test('retargeting a workspace alias during creation does not move its saved binding', async (t) => {
  const firstWorkspace = await sqlWorkspace(t), secondWorkspace = await sqlWorkspace(t)
  const parent = await mkdtemp(join(tmpdir(), 'learn-reminder-retarget-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const alias = join(parent, 'linked-workspace')
  await symlink(firstWorkspace, alias, 'dir')
  const schedule = fakeSchedule(), entered = deferred(), release = deferred()
  const create = schedule.create.bind(schedule)
  schedule.create = async (...args) => { entered.resolve(); await release.promise; return create(...args) }
  const pending = createReminders(schedule, defaults).ensure(alias, 'session-a', defaults.time)
  await entered.promise
  await unlink(alias)
  await symlink(secondWorkspace, alias, 'dir')
  release.resolve()
  const record = await pending
  assert.deepEqual(await store.readJson(store.paths(firstWorkspace).reminder, null), { sessionId: 'session-a', id: record.id })
  assert.equal(await store.readJson(store.paths(secondWorkspace).reminder, null), null)
})

test('unavailable or non-directory workspace fails before native reminder creation', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'learn-reminder-unavailable-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const schedule = fakeSchedule(), reminders = createReminders(schedule, defaults)
  const missing = join(parent, 'not-created')
  await assert.rejects(reminders.ensure(missing, 'session-a', defaults.time), { code: 'ENOENT' })
  const file = join(parent, 'file')
  await writeFile(file, 'not a workspace')
  await assert.rejects(reminders.ensure(file, 'session-a', defaults.time), /must be a directory/)
  const broken = join(parent, 'broken')
  await symlink(missing, broken, 'dir')
  await assert.rejects(reminders.ensure(broken, 'session-a', defaults.time), { code: 'ENOENT' })
  assert.equal(schedule.rows.length, 0)
  await mkdir(missing)
  const record = await reminders.ensure(missing, 'session-a', defaults.time)
  assert.equal(schedule.rows.length, 1, 'a later valid directory is not blocked by the failed lookup')
  assert.deepEqual(await store.readJson(store.paths(missing).reminder, null), { sessionId: 'session-a', id: record.id })
})


test('retarget edits one native task without changing paused, deleted or in-flight state', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-retarget-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await store.withWorkspaceWrite(cwd, () => store.writeJson(store.paths(cwd).reminder, { id: 'existing', sessionId: 'old' }))
  const args = { cwd, topicId: 'test-topic', sessionId: 'main' }
  const task = {
    id: 'existing', kind: 'daily', prompt: REMINDER_PROMPT, status: 'active', updatedAt: 'revision',
    target: { kind: 'session', sessionId: 'old' }, scheduledAt: new Date(Date.now() + 3600000).toISOString(),
  }
  let edits = 0
  let current = { ...task, executionActive: true }
  const schedule = {
    catalog: async () => current ? [current] : [],
    async edit({ id, action, expectedUpdatedAt, patch }, actor) {
      edits++
      assert.equal(id, 'existing')
      assert.equal(action, 'update')
      assert.equal(actor, 'main')
      assert.equal(expectedUpdatedAt, current.updatedAt)
      assert.deepEqual(Object.keys(patch).sort(), ['prompt', 'target'])
      assert.deepEqual(patch.target, { kind: 'session', sessionId: 'main' })
      assert.match(patch.prompt, /learning_summary.*test-topic/)
      current = { ...current, ...patch }
      return current
    },
  }
  assert.deepEqual(await retargetReviewReminder(schedule, args), { status: 'delivery_pending', changed: false })
  current = { ...task, scheduledAt: '2000-01-01T00:00:00.000Z' }
  assert.deepEqual(await retargetReviewReminder(schedule, args), { status: 'delivery_pending', changed: false })
  current = { ...task, status: 'paused' }
  assert.deepEqual(await retargetReviewReminder(schedule, args), { status: 'paused', changed: true })
  assert.deepEqual(await retargetReviewReminder(schedule, args), { status: 'paused', changed: false })
  assert.equal(current.scheduledAt, task.scheduledAt)
  current = { ...task, prompt: LEGACY_REMINDER_PROMPT }
  assert.deepEqual(await retargetReviewReminder(schedule, args), { status: 'active', changed: true })
  assert.deepEqual(await retargetReviewReminder(schedule, args), { status: 'active', changed: false })
  current = { ...task, prompt: LEGACY_REMINDER_PROMPT + ' altered' }
  assert.deepEqual(await retargetReviewReminder(schedule, args), { status: 'customized', changed: false })
  current = { ...task, prompt: LEGACY_REMINDER_PROMPT, target: { kind: 'session', sessionId: 'other' } }
  assert.deepEqual(await retargetReviewReminder(schedule, args), { status: 'customized', changed: false })
  current = null
  assert.deepEqual(await retargetReviewReminder(schedule, args), { status: 'deleted', changed: false })
  assert.equal(edits, 2)
})

test('only explicit scheduling upgrades an untouched legacy prompt', async (t) => {
  const cwd = await sqlWorkspace(t)
  const schedule = fakeSchedule(), reminders = createReminders(schedule, defaults)
  const task = await reminders.ensure(cwd, 'original', defaults.time)
  task.prompt = LEGACY_REMINDER_PROMPT
  await reminders.ensure(cwd, 'second')
  assert.equal(task.prompt, LEGACY_REMINDER_PROMPT)
  await reminders.ensure(cwd, 'second', '08:30')
  assert.equal(task.prompt, REMINDER_PROMPT)
  task.prompt = 'My custom reminder'
  await reminders.ensure(cwd, 'second', '09:00')
  assert.equal(task.prompt, 'My custom reminder')
  await assert.rejects(reminders.ensure(cwd, 'second', '10:00', AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(task.time, '09:00:00.000')
})

test('ensure validates store before creating a reminder and deletes newly created schedule if saving binding fails', async (t) => {
  // 1. Legacy unmigrated JSON workspace fails before calling schedule.create
  const legacyCwd = await mkdtemp(join(tmpdir(), 'learn-reminder-legacy-'))
  t.after(() => rm(legacyCwd, { recursive: true, force: true }))
  await mkdir(join(legacyCwd, '.learn'))
  await writeFile(join(legacyCwd, '.learn', 'course.json'), '{}')
  const legacySchedule = fakeSchedule()
  await assert.rejects(
    createReminders(legacySchedule, defaults).ensure(legacyCwd, 'sess-legacy', '08:00'),
    { code: 'MIGRATION_REQUIRED' },
  )
  assert.equal(legacySchedule.rows.length, 0, 'must not create a schedule for an unmigrated store')

  // 2. Write failure after schedule.create compensates by deleting the newly created schedule
  const failCwd = await sqlWorkspace(t)
  const failSchedule = fakeSchedule()
  const origCreate = failSchedule.create.bind(failSchedule)
  const deletedIds = []
  const origEdit = failSchedule.edit.bind(failSchedule)
  failSchedule.edit = async (req, actor) => {
    if (req.action === 'delete') deletedIds.push(req.id)
    return origEdit(req, actor)
  }
  failSchedule.create = async (...args) => {
    const rec = await origCreate(...args)
    // Simulate a conflicting migration lock appearing between schedule.create and binding save
    await writeFile(join(failCwd, '.learn', '.migration.lock'), '{}')
    return rec
  }
  await assert.rejects(
    createReminders(failSchedule, defaults).ensure(failCwd, 'sess-fail', '09:30'),
  )
  assert.equal(deletedIds.length, 1, 'must compensate by deleting the orphaned schedule')
  assert.equal(failSchedule.rows.length, 0, 'no orphan schedule may remain')
})

