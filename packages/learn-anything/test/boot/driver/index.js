// Test-only Cordis observer on an isolated Web profile. The tutor, session,
// workspace, scheduler, projections, tools and store all come from the host.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createReminders } from '../../../src/host/reminder.js'
import { createLearningTopics } from '../../../src/host/topics.js'
import { readMapSnapshot, saveMapSnapshot } from '../../../src/host/model.js'
import { readSqliteSnapshot, commitSqliteSnapshot } from '../../../src/host/sqlite-store.js'
import { openTutor, send, events } from './session.mjs'
import { map, resume, simulate } from '../fixtures.mjs'

export const name = 'learn-driver'
export const inject = ['sessionController', 'workspaceRegistry', 'agentPresets', 'schedule', 'sessions', 'sessionQuery']
const cwd = process.cwd()
const database = '.learn/learner.sqlite'

async function checkReminders(schedule, sessionId) {
  const defaults = { time: new Date(Date.now() + 7200000).toISOString().slice(11, 16), timeZone: 'UTC' }
  const first = createReminders(schedule, defaults), second = createReminders(schedule, defaults)
  symlinkSync(cwd, '../alias', 'dir')
  assert.equal(await first.ensure(cwd, sessionId), null)
  assert.equal((await schedule.catalog()).length, 0)
  const [reminder, alias] = await Promise.all([first.ensure(cwd, sessionId, defaults.time), second.ensure('../alias', sessionId, defaults.time)])
  assert.equal(reminder.id, alias.id)
  assert.equal((await schedule.catalog()).length, 1)
  const paused = await schedule.edit({ id: reminder.id, action: 'update', patch: { active: false } }, sessionId)
  assert.equal(paused.status, 'paused')
  assert.equal((await first.ensure(cwd, sessionId)).status, 'paused')
  const restored = await second.ensure(cwd, sessionId, defaults.time)
  assert.equal(restored.id, reminder.id)
  assert.equal(restored.status, 'active')
  await schedule.edit({ id: reminder.id, action: 'delete' }, sessionId)
  assert.equal(await first.ensure(cwd, sessionId), null)
}

async function checkDelivery(schedule, agent) {
  const sessionId = agent.session.id
  const create = title => schedule.create({
    title, prompt: 'boot-only ' + title + ' reminder', timing: { kind: 'after', after_seconds: 1 },
    target: { kind: 'session', sessionId },
  }, sessionId)
  const paused = await create('paused')
  await schedule.edit({ id: paused.id, action: 'update', patch: { active: false } }, sessionId)
  const due = await create('scheduled')
  const deadline = Date.now() + 15000
  const history = async id => (await schedule.history({ id, limit: 10 })).records
  while (!(await history(due.id)).length && Date.now() < deadline) await delay(100)
  await agent.whenIdle()
  const delivered = await history(due.id)
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].targetSessionId, sessionId)
  assert.equal(delivered[0].prompt, 'boot-only scheduled reminder')
  assert.equal((await history(paused.id)).length, 0)
  const entries = await schedule.catalog()
  assert.equal(entries.find(e => e.id === due.id).status, 'ended')
  assert.equal(entries.find(e => e.id === paused.id).status, 'paused')
  const messages = events(agent).filter(e => e.type === 'user/message' && e.data.source?.kind === 'schedule')
  assert.equal(messages.length, 1)
  assert.match(JSON.stringify(messages[0].data.content), /boot-only scheduled reminder/)
}

async function checkTopics(ctx, agent, mastered) {
  const topics = ctx.get('learningTopics')
  const [topic] = topics.list()
  const { topicId } = topic
  const { revision } = await readMapSnapshot(cwd)
  await saveMapSnapshot(cwd, { expected: revision, patch: { kpStatus: { id: 'empty', status: 'fluent' } } })
  const summary = await topics.summary(topicId)
  assert.equal(summary.mastered, mastered, 'self-marked fluency must not count towards verified mastery')
  assert.equal(summary.total, 2)
  assert.equal(summary.courseName, map.goal)
  const resumed = await topics.open({ topicId, mode: 'resume', requestId: 'resume-1' })
  assert.equal(resumed.created, false)
  assert.equal(resumed.sessionId, agent.session.id)
  const options = { topicId, mode: 'fresh', requestId: 'fresh-1' }
  const fresh = await topics.open(options)
  assert.ok(fresh.created)
  assert.notEqual(fresh.sessionId, agent.session.id)
  assert.deepEqual(await topics.open(options), fresh)
  assert.equal(ctx.get('sessions').get(fresh.sessionId).header.cwd, cwd)
  assert.equal((await topics.summary(topicId)).mastered, mastered)
}

async function checkDeletedSession(ctx, mastered) {
  // DSH cannot delete a session while its writer is held. Own and release
  // this fixture's handle so the check starts with a persisted, closed tutor.
  const handle = await ctx.get('agents').create({ meta: { cwd, agentPreset: 'learn-tutor' } })
  const sessionId = handle.agent.id
  await ctx.get('sessions').flush(handle.agent.session)
  await handle.dispose()
  const topics = createLearningTopics(ctx, {
    topicsRoot: resolve('../deletion-topics'), existingTopics: [{ name: 'SQL', cwd, sessionId }],
  })
  try {
    const [{ topicId }] = topics.list()
    const options = { topicId, mode: 'resume', requestId: 'before-delete' }
    assert.equal((await topics.open(options)).sessionId, sessionId)
    assert.deepEqual(await ctx.get('workspaceRegistry').deleteSession(sessionId), [sessionId])
    await assert.rejects(topics.open(options), { code: 'SESSION_UNAVAILABLE' })
    const replacement = await topics.open({ ...options, requestId: 'after-delete' })
    assert.ok(replacement.created)
    assert.notEqual(replacement.sessionId, sessionId)
    assert.equal(ctx.get('sessions').get(replacement.sessionId).header.cwd, cwd)
    assert.equal((await topics.summary(topicId)).mastered, mastered)
  } finally {
    topics.close()
  }
}

async function check(ctx, calls) {
  await ctx.get('loader')?.await()
  const presets = ctx.get('agentPresets')
  const learning = (await presets.list()).filter(p => p.id.startsWith('learn-'))
  assert.deepEqual(learning.map(p => p.id), ['learn-tutor'])
  assert.equal(learning[0].broken, undefined)
  const agent = await openTutor(ctx)
  const [composition] = presets.inspectCompositions(agent.ctx)
  const modules = composition.modules.map(row => row.moduleName)
  for (const name of ['dsh-bash-sandbox', 'dsh-tool-bash', 'dsh-time-context']) {
    assert.ok(modules.includes('@deepseek-ai/' + name), name + ' must be active in the tutor preset')
  }
  assert.ok(ctx.get('auxiliaryModel')?.list?.().some(t => t.id === 'corilo-learn-decisions'), 'learn auxiliary-model slot must be registered')
  const schedule = ctx.get('schedule')
  await checkReminders(schedule, agent.session.id)
  const old = readSqliteSnapshot(database)
  writeFileSync('.learn/probe.txt', 'intact')
  writeFileSync('aggregate.md', '# Aggregate\n\nMATERIAL_ONLY Count all orders, including guests.')
  const turn = await send(agent, `我按提示写了 COUNT(*)，两个游客下了三笔订单。请保留学习记录并在每天 ${process.env.EXPECT_REMINDER_TIME} 提醒我复习。`)
  const results = turn.filter(e => e.type === 'tool/result')
  assert.ok(results.length, 'Tutor produced no tool results')
  assert.equal(results[0].data.meta?.learnStats, null)
  assert.deepEqual(results.find(e => e.data.meta?.learnVisual)?.data.meta.learnVisual, simulate)
  assert.equal(readFileSync('.learn/probe.txt', 'utf8'), 'intact')
  for (const path of ['.learn/blocked.txt', '.learn/blocked-shell.txt']) assert.ok(!existsSync(path))
  assert.throws(() => commitSqliteSnapshot(database, old.snapshot, old.revision, old.instanceId), { code: 'LEARN_CONFLICT' })
  const { documents } = readSqliteSnapshot(database).snapshot
  const kp = documents['kp/count']
  assert.equal(kp.notebook.intuition, 'COUNT(*) includes guests.')
  assert.equal(documents.course.capstone.criteria[0].id, 'visitor')
  assert.equal(documents.course.resume.headline, resume.headline)
  assert.deepEqual(documents.course.resume.artifacts, resume.artifacts)
  const enabled = process.env.EXPECT_DECISIONS === '1'
  assert.equal(calls.length, enabled ? 1 : 0)
  if (enabled) {
    const input = JSON.parse(calls[0].input)
    assert.equal(input.claim.assistance, 'none')
    assert.match(input.recentDialogue, /两个游客/)
    assert.doesNotMatch(input.recentDialogue, /MATERIAL_ONLY/)
  }
  assert.equal(kp.evidence.length, 1)
  assert.equal(kp.evidence[0].kind, enabled ? 'guided' : 'transfer')
  assert.equal(kp.capability.verified, !enabled)
  const stats = results.find(e => e.data.meta?.learnStats?.resume)?.data.meta.learnStats
  assert.equal(stats.mastered, Number(!enabled))
  const daily = (await schedule.catalog()).filter(entry => entry.kind === 'daily')
  assert.equal(daily.length, 1)
  assert.equal(daily[0].time.slice(0, 5), process.env.EXPECT_REMINDER_TIME)
  assert.match(daily[0].prompt, /learn_review/)
  assert.equal(daily[0].target.sessionId, agent.session.id)
  await checkDelivery(schedule, agent)
  await checkTopics(ctx, agent, Number(!enabled))
  await checkDeletedSession(ctx, Number(!enabled))
  console.log('Tutor host checks passed')
}

export function apply(ctx) {
  const calls = []
  // Register even in the default profile so an unexpected data transfer fails.
  ctx.provide('geminiDecisions', {
    async decide(request, { signal }) {
      signal.throwIfAborted()
      calls.push(request)
      return { answers: { only_echoed_hint: { noul: .96 }, lacks_independent_evidence: { noul: .3 } } }
    },
  })
  const exit = ctx.get('appExit')
  check(ctx, calls).then(() => exit(0), error => { console.error(error); exit(1) })
}
