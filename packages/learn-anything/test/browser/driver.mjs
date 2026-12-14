import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as store from '../../src/host/store.js'
import { grade, emptyReviews } from '../../src/host/review.js'
import { openTutor, send } from '../boot/driver/session.mjs'

export const inject = ['sessionController', 'workspaceRegistry', 'agents', 'agentDefaultModel']
const course = {
  goal: 'SQL lab', status: 'active', chapters: [{ id: 'ch1', title: 'Aggregation', kpIds: ['count', 'empty'] }],
  resources: [], capstoneTask: 'Count every visit', acceptanceCriteria: ['Try a missing ID'],
}
const count = {
  id: 'count', title: 'Counting visitors', kind: 'knowledge', phase: 'build', mastery: 'none',
  models: [{
    id: 'old', concept: 'Visitor counts', phase: 'build',
    targetMap: { statement: { text: 'Legacy observation about missing IDs.' }, examples: [] },
  }],
  facts: [{ id: 'fact', prompt: 'What is ignored?', answer: 'NULL values' }],
}
const empty = { id: 'empty', title: 'Empty tables', kind: 'knowledge', phase: 'describe', mastery: 'none' }

async function prepareWorkspaces(ctx) {
  // Two v0.3 fixtures, one SQLite and one JSON. New tools update the former.
  // The latter exercises HTTP compatibility without triggering migration.
  const cwd = process.cwd()
  const files = store.paths(cwd)
  const reviews = emptyReviews()
  grade(reviews, 'count', 3, new Date('2025-01-01T00:00:00Z'))
  const legacyCard = reviews.cards.count
  reviews.cards = { 'count/old': { ...legacyCard, modelId: 'old' } }
  const due = structuredClone(reviews)
  // The last tool event is recorded before the review falls due.
  reviews.cards['count/old'].card.due = new Date(Date.now() + 86_400_000)
  await store.withWorkspaceWrite(cwd, async () => {
    await store.writeJson(files.course, course)
    await store.writeJson(files.kp('count'), count)
    await store.writeJson(files.kp('empty'), empty)
    await store.writeJson(files.reviews, reviews)
  })
  const legacy = resolve('../legacy')
  const paths = store.paths(legacy)
  mkdirSync(paths.kpDir, { recursive: true })
  for (const [path, data] of [[paths.course, course], [paths.kp('count'), count], [paths.kp('empty'), empty]]) {
    writeFileSync(path, JSON.stringify(data))
  }
  await ctx.sessionController.create({ sessionId: 'json-flow', cwd: legacy, agentPreset: 'learn-tutor' })
  await ctx.sessionController.create({ sessionId: 'ordinary', cwd, agentPreset: 'standard' })
  await ctx.agents.create({
    sessionId: 'child', meta: { cwd, agentPreset: 'learn-tutor', origin: 'subagent', delegationDepth: 1 },
    agentOptions: ctx.agentDefaultModel.currentSelection(),
  })
  return due
}

async function prepareMain(ctx) {
  const [topic] = ctx.get('learningTopics').list()
  writeFileSync('../topic', topic.topicId)
  const main = resolve('../coordinator')
  mkdirSync(main)
  const workspace = await ctx.workspaceRegistry.create(main, 'Assistant')
  const { sessionId } = await ctx.sessionController.create({
    workspaceId: workspace.id, agentPreset: 'superagent-coordinator', sessionId: 'bound-main',
  })
  const { agent } = await ctx.sessionController.resolveAgent(sessionId)
  const results = await send(agent, '请查看 SQL 主题的学习进度。')
  const [list, summary] = results.filter(e => e.type === 'tool/result')
  assert.ok(!list.data.message.isError, JSON.stringify(list.data.message.content))
  assert.ok(JSON.parse(list.data.message.content[0].text).topics.some(item => item.topicId === topic.topicId))
  assert.equal(summary.data.meta?.coriloLearning?.card, 'summary')
  assert.equal(summary.data.meta.coriloLearning.value.topicId, topic.topicId)
  await ctx.sessionController.create({
    workspaceId: workspace.id, agentPreset: 'superagent-coordinator', sessionId: 'unbound-main',
  })
  const { agent: unbound } = await ctx.sessionController.resolveAgent('unbound-main')
  assert.ok(!unbound.ctx.tools.getAll(unbound).some(tool => tool.name.startsWith('learning_')))
}

async function prepare(ctx) {
  await ctx.get('loader')?.await()
  const due = await prepareWorkspaces(ctx)
  const tutor = await openTutor(ctx)
  const events = await send(tutor, '请演示用户和游客订单的区别，然后留下下次可以继续的步骤。')
  const tools = events.filter(e => e.type === 'tool/result')
  for (const event of tools) assert.ok(!event.data.message.isError, JSON.stringify(event.data.message.content))
  assert.equal(tools.filter(e => e.data.meta?.learnVisual).length, 5)
  assert.equal(tools.at(-1).data.meta.learnStats.due, 0)
  // Advance only this disposable card. The composer must refresh stale
  // projection data when a learner returns after a break.
  const cwd = process.cwd()
  await store.withWorkspaceWrite(cwd, () => store.writeJson(store.paths(cwd).reviews, due))
  await ctx.sessionController.rename({ sessionId: tutor.session.id, title: 'Visitor lab' })
  if (process.env.FOUR_PLUGINS === '1') await prepareMain(ctx)
  writeFileSync('../ready', tutor.session.id)
}

export function apply(ctx) {
  prepare(ctx).catch(error => { console.error(error); ctx.get('appExit')(1) })
}
