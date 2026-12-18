import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runProfile } from '../boot/profile.mjs'

const work = process.argv[2]

function extractMaterialId(request) {
  const raw = JSON.stringify(request?.messages ?? [])
  return /\b(m-[a-z0-9]{6,})\b/.exec(raw)?.[1] ?? ''
}

const ACTION_CARD_PAYLOAD = JSON.stringify({
  action: 'learn_next',
  title: '接下来想怎么学？',
  brief: '可以先推进 WHERE 的下一边界，或者立刻做一个小检测。',
  details: {
    options: [
      { id: 'next', label: '继续下一小步', prompt: '继续讲 WHERE 条件与边界。', kind: 'continue' },
      { id: 'example', label: '换个例子看看', prompt: '举一个订单表例子说明 WHERE。', kind: 'example' },
    ],
  },
})

const turns = [
  // Turn 0 (driver): ingest guide.md + create 2-chapter SQL course referencing block #2
  {
    plan: [
      { name: 'ingest_material', input: { path: 'guide.md', title: 'SQL 查询基础教程' } },
      {
        name: 'learn_map',
        input: req => {
          const id = extractMaterialId(req)
          return {
            action: 'save',
            goal: '系统掌握 SQL 查询',
            domain: 'procedural',
            chapters: [
              {
                id: 'ch1',
                title: '基础筛选',
                kps: [
                  { id: 'where', title: 'WHERE 条件', sources: [`${id}#2`] },
                  { id: 'distinct', title: '去重计数' },
                ],
              },
              {
                id: 'ch2',
                title: '分组聚合',
                kps: [{ id: 'groupby', title: 'GROUP BY' }],
              },
            ],
            resources: [{ title: 'SQL 基础讲义', url: `${id}#2`, note: 'WHERE 行筛选章节' }],
          }
        },
      },
    ],
    answer: '已导入教程并建立两阶段学习地图。',
  },
  // Turn 1 (driver): material_preread -> spawn child calls structured_output with a fake ref to prove sanitization
  {
    plan: [
      {
        name: 'material_preread',
        input: req => ({ materialId: extractMaterialId(req), focus: 'WHERE 条件', maxNodes: 3 }),
      },
      {
        name: 'structured_output',
        input: req => {
          const id = extractMaterialId(req)
          return {
            overview: '完整 SQL 教程概览（来自 DSH spawn 子智能体）。',
            sections: [
              {
                title: '基础筛选与去重',
                blockRefs: [`${id}#1`, `${id}#2`, 'm-hallucinated#99'],
                summary: '覆盖 SELECT、WHERE 与 DISTINCT。',
              },
            ],
            firstStageDraft: {
              stageTitle: '第 1 阶段：WHERE 条件起步',
              rationale: '先掌握行筛选，再推进分组聚合。',
              nodes: [
                {
                  title: 'WHERE 行筛选',
                  sourceRefs: [`${id}#2`, 'm-fake#7'],
                  goal: '用 WHERE 筛选满足条件的订单记录',
                },
              ],
            },
          }
        },
      },
    ],
    answer: '已完成材料预读，并过滤幻觉引用。',
  },
  // Turn 2 (driver, last turn visible in browser): material_read + learn_note + learn_map resume + action-card
  {
    plan: [
      {
        name: 'material_read',
        input: req => ({ blocks: [`${extractMaterialId(req)}#2`] }),
      },
      {
        name: 'learn_note',
        input: req => ({
          action: 'save',
          kpId: 'where',
          intuition: 'WHERE 在聚合前先按行过滤，注意 NULL 比较不返回真。',
          addEntries: [
            { kind: 'pitfall', text: '把 NULL = NULL 当成真值会漏掉空值行。', source: `${extractMaterialId(req)}#2` },
          ],
        }),
      },
      {
        name: 'learn_map',
        input: {
          action: 'update',
          resume: {
            kpId: 'where',
            headline: '正在学习 WHERE 行筛选',
            nextStep: '尝试比较 NULL 与普通数字筛选结果',
            openQuestion: 'SPOILER_OPEN_QUESTION_999',
          },
        },
      },
    ],
    answer: `这是为你整理的 **WHERE 条件** 核心要点与学习材料引用。\n\n\`\`\`action-card\n${ACTION_CARD_PAYLOAD}\n\`\`\``,
  },
  // Turn 3 (browser F2: clicking learn_next option)
  {
    plan: [],
    answer: '已按你的选择继续下一小步。',
  },
  // Turn 4 (browser F3: clicking Learning Island 30s refresh CTA)
  {
    plan: [],
    answer: '开始 30 秒保鲜回访。',
  },
  // Turn 5 (browser M2: notes "教给学徒" -> learn_apprentice -> apprentice + audit spawn children)
  {
    plan: [
      { name: 'learn_apprentice', input: { kpId: 'where', task: 'score 列依次是 90、NULL、70。WHERE score <> 80 会返回几行？' } },
      {
        name: 'structured_output',
        input: {
          steps: [
            { text: 'WHERE 逐行过滤', basis: 'note', quote: 'WHERE 在聚合前先按行过滤' },
            { text: 'NULL 比较不返回真，所以 NULL 行被过滤', basis: 'note', quote: 'NULL 比较不返回真' },
            { text: '<> 对 NULL 也算不等于', basis: 'note', quote: 'NULL 不等于任何值时返回真' },
          ],
          answer: '2 行', confidence: 'low', gaps: ['老师没教我：<> 和 = 对 NULL 是否一样？'],
        },
      },
      {
        name: 'structured_output',
        input: {
          expertAnswer: 'EXPERT_SECRET_ANSWER_777',
          unsupportedSteps: [],
          noteGaps: [{ text: '讲解没说清 NULL 与任何比较运算（包括 <>）都得到 UNKNOWN', severity: 'must' }],
          verdict: 'gap_exposed',
        },
      },
    ],
    answer: '学徒卡在 <> 与 NULL 上，先看看它的疑问。',
  },
]

await runProfile({
  work,
  driver: join(import.meta.dirname, 'native-abc-driver.mjs'),
  archive: process.env.LEARN_ANYTHING_ARCHIVE,
  mock: { turns },
  onUrl: url => writeFileSync(join(work, 'web.url'), url, { mode: 0o600 }),
})
