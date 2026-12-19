import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as store from '../../src/host/store.js'
import { emptyReviews, grade } from '../../src/host/review.js'
import { FLASH_MODEL, send } from '../boot/driver/session.mjs'

export const inject = ['sessionController', 'workspaceRegistry', 'agents', 'agentDefaultModel']

const GUIDE_TEXT = [
  '# 第 1 章 SELECT 查询入门',
  '',
  '查询语句从单张表选出需要展示的列，避免无意义的 SELECT * 全列扫描。',
  '在分析订单或访客数据时，先明确需要的字段与业务含义。',
  '',
  '# 第 2 章 WHERE 条件筛选',
  '',
  'WHERE 子句在分组和聚合之前逐行过滤记录。',
  '注意 SQL 三值逻辑：NULL 与任何值比较的结果都是 UNKNOWN，不会通过 WHERE 过滤。',
  '如果需要判断空值，必须显式使用 IS NULL 或 IS NOT NULL。',
  '',
  '# 第 3 章 DISTINCT 去重统计',
  '',
  '使用 DISTINCT 可以去除结果集中的重复值，常与 COUNT 组合计算独立访客数。',
  '',
  '# 第 4 章 GROUP BY 分组聚合',
  '',
  'GROUP BY 会把相同键值的行归并到同一组，并在每组上计算 SUM、COUNT 等聚合函数。',
  ...Array.from({ length: 50 }, (_, i) => `补充说明段落 ${i + 1}：结合真实业务表练习 SQL 条件与聚合边界。`),
].join('\n')

function listToolNames(agent) {
  return agent.ctx.tools.getAll(agent).map(t => t.name)
}

async function prepare(ctx) {
  await ctx.get('loader')?.await()
  const cwd = process.cwd()
  writeFileSync(resolve(cwd, 'guide.md'), GUIDE_TEXT, 'utf8')

  const workspace = await ctx.workspaceRegistry.create(cwd, 'SQL')
  const { sessionId: tutorId } = await ctx.sessionController.create({
    workspaceId: workspace.id, agentPreset: 'learn-tutor', sessionId: 'tutor-flow',
  })
  await ctx.sessionController.selectModel({ sessionId: tutorId, ...FLASH_MODEL })
  const { agent: tutor, error: tutorErr } = await ctx.sessionController.resolveAgent(tutorId)
  if (tutorErr) throw tutorErr
  await tutor.whenIdle()
  await ctx.sessionController.rename({ sessionId: tutor.session.id, title: 'SQL 进阶实验' })

  await ctx.sessionController.create({
    workspaceId: workspace.id, agentPreset: 'standard', sessionId: 'ordinary-abc',
  })
  await ctx.sessionController.rename({ sessionId: 'ordinary-abc', title: '普通对话' })
  const { agent: ordinary } = await ctx.sessionController.resolveAgent('ordinary-abc')
  await ordinary.whenIdle()

  const childHandle = await ctx.agents.create({
    sessionId: 'child-abc',
    meta: { cwd, agentPreset: 'learn-tutor', origin: 'subagent', delegationDepth: 1 },
    agentOptions: ctx.agentDefaultModel.currentSelection(),
  })
  const child = childHandle?.ctx ? childHandle : (childHandle?.agent ?? ctx.agents.get('child-abc'))

  // Verify tool exposure boundaries on real DSH presets.
  const tutorTools = listToolNames(tutor)
  const ordinaryTools = listToolNames(ordinary)
  const childTools = listToolNames(child)
  assert.ok(tutorTools.includes('material_preread'), 'tutor must mount material_preread')
  assert.ok(!ordinaryTools.includes('material_preread'), 'standard must not mount material_preread')
  assert.ok(!childTools.includes('material_preread'), 'subagent must not mount material_preread')

  const terminalControllerMounted = Boolean(ctx.get('terminalController'))
  if (terminalControllerMounted) {
    assert.ok(tutorTools.includes('learn_terminal_list'), 'tutor must mount learn_terminal_list')
    assert.ok(tutorTools.includes('learn_terminal_read'), 'tutor must mount learn_terminal_read')
    assert.ok(!ordinaryTools.includes('learn_terminal_list'), 'standard must not mount learn_terminal_list')
    assert.ok(!childTools.includes('learn_terminal_read'), 'subagent must not mount learn_terminal_read')
  }

  // Turn 0: ingest guide.md + create 2-chapter map.
  const turn0 = await send(tutor, '导入 guide.md 并创建两阶段 SQL 学习地图。')
  const t0Tools = turn0.filter(e => e.type === 'tool/result')
  assert.equal(t0Tools.length, 2)
  for (const ev of t0Tools) assert.ok(!ev.data.message.isError, JSON.stringify(ev.data.message.content))
  const ingestText = t0Tools[0].data.message.content[0].text
  const materialId = /id=(m-[a-z0-9]+)/.exec(ingestText)?.[1]
  assert.ok(materialId, ingestText)

  // Seed one overdue review card for `where` before Turn 2 emits learnStats.
  const reviews = emptyReviews()
  grade(reviews, 'where', 3, new Date('2025-01-01T00:00:00Z'))
  await store.withWorkspaceWrite(cwd, () => store.writeJson(store.paths(cwd).reviews, reviews))

  // Turn 1: test F5 material_preread via real DSH spawn subagent.
  const turn1 = await send(tutor, '用 material_preread 预读 SQL 查询基础教程。')
  const t1Tools = turn1.filter(e => e.type === 'tool/result')
  assert.equal(t1Tools.length, 1)
  assert.ok(!t1Tools[0].data.message.isError, JSON.stringify(t1Tools[0].data.message.content))
  const prereadText = t1Tools[0].data.message.content[0].text
  assert.match(prereadText, /subagent \(spawn\)/)
  assert.doesNotMatch(prereadText, /m-hallucinated#99|m-fake#7/)
  assert.match(prereadText, /material_read/)

  // Turn 2: material_read + learn_note + learn_map resume + action-card in final turn.
  const turn2 = await send(tutor, '读取教程第2块、记一条笔记、记录断点并给出下一步卡片。')
  const t2Tools = turn2.filter(e => e.type === 'tool/result')
  assert.equal(t2Tools.length, 3)
  for (const ev of t2Tools) assert.ok(!ev.data.message.isError, JSON.stringify(ev.data.message.content))
  const readMeta = t2Tools[0].data.meta
  assert.equal(readMeta?.learnSources?.[0]?.ref, `${materialId}#2`)
  assert.equal(readMeta?.learnSources?.[0]?.ready, true)
  const lastStats = t2Tools.at(-1).data.meta?.learnStats
  assert.equal(lastStats?.due, 1)
  assert.equal(lastStats?.stage?.index, 1)
  assert.equal(lastStats?.stage?.totalChapters, 2)
  assert.equal(lastStats?.resume?.openQuestion, 'SPOILER_OPEN_QUESTION_999')

  // Verify zero ctx.goals records created by Learn Anything.
  const goalsService = ctx.get('goals')
  const goalsForTutor = typeof goalsService?.list === 'function'
    ? (await goalsService.list(tutor.session.id)) ?? []
    : []
  assert.equal(goalsForTutor.length, 0, 'Learn Anything must never create ctx.goals records')

  writeFileSync('../abc-meta.json', JSON.stringify({
    tutorSessionId: tutor.session.id,
    ordinarySessionId: 'ordinary-abc',
    materialId,
    sourceRef: `${materialId}#2`,
    readerPath: readMeta.learnSources[0].path,
    readerLine: readMeta.learnSources[0].line,
    terminalControllerMounted,
    prereadText,
  }), 'utf8')
  writeFileSync('../ready', tutor.session.id, 'utf8')
}

export function apply(ctx) {
  prepare(ctx).catch(error => { console.error(error); ctx.get('appExit')(1) })
}
