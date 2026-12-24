/** Tools mounted only in the learn-tutor preset. The host owns sessions and scheduling. */
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { z as zod } from 'zod'
import {
  DEFAULT_DECISION_TIMEOUT_MS,
  configureDecisions,
  getGeminiDecisions,
  useDecisionLogger,
  useGeminiDecisions,
  withDecisionConfig,
} from './gemini-service.js'
import { instanceLayout } from './instance.js'
import { computeLearnStats, DOMAINS, kpFreshnessMap, KP_STATUSES, normalizeCourse, normalizeKp } from './model.js'
import { createReminders } from './reminder.js'
import { emptyReviews, selectInterleaveGroup } from './review.js'
import { detectBackend, listKps, paths, readJson, withWorkspaceRead } from './store.js'
import { titleAfterGoal } from './title.js'
import { standaloneTopicsRoot } from './topics.js'
import { checkPracticeEvidence, registerPractice } from './practice.js'
import { ALL_TOOLS, APPRENTICE_TOOLS, INGEST_TOOLS, PREREAD_TOOLS, withToolTransaction } from './tools.js'
import { resolveSourceTargets } from './ingest.js'
import { registerTerminalTools } from './terminal.js'
import { registerLearnNextSkill } from './action-cards.js'

export const name = 'learn-anything'
export const inject = ['tools', 'systemPrompt', 'sessionProjections']
export const Config = z.object({
  useDecisions: z.boolean().description('已迁至顶层 learn-anything-ui 配置；仅作旧预设补丁兼容保留。'),
  decisionsIncludeRepoBlocks: z.boolean().description('已迁至顶层 learn-anything-ui 配置；仅作旧预设补丁兼容保留。'),
  decisionTimeoutMs: z.natural().min(1).description('已迁至顶层 learn-anything-ui 配置；仅作旧预设补丁兼容保留。'),
})

const statsSchema = zod.object({
  goal: zod.string(), domain: zod.enum(DOMAINS),
  current: zod.object({ id: zod.string(), title: zod.string(), status: zod.enum(KP_STATUSES) }).nullable(),
  due: zod.number(), fading: zod.number(), total: zod.number(), skipped: zod.number(),
  explored: zod.number().optional(), mastered: zod.number(), needsRefresh: zod.number().optional(),
  fluent: zod.number(), selfMarkedFluent: zod.number(), percent: zod.number(),
  resume: zod.object({
    kpId: zod.string(), headline: zod.string(), lastAccomplished: zod.string(),
    nextStep: zod.string(), openQuestion: zod.string(), artifacts: zod.array(zod.string()), updatedAt: zod.string(),
  }).nullable(),
  decisionsActive: zod.boolean(),
  stage: zod.object({
    id: zod.string(), title: zod.string(), index: zod.number(), totalChapters: zod.number(),
    explored: zod.number().optional(), mastered: zod.number(), total: zod.number(),
  }).nullable().optional(),
}).nullable()

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
}

/** Only settled dialogue. In DSH 0.3 the assistant message is nested, unlike a user message. */
export function extractRecentTurnSnippet(session, maxChars = 2200) {
  if (typeof session?.eventAt !== 'function' || !Number.isSafeInteger(session.seq) || maxChars <= 0) return null
  const lines = []
  let remaining = maxChars
  for (let i = session.seq - 1; i >= 0 && lines.length < 4 && remaining > 0; i--) {
    const event = session.eventAt(i)
    const learner = event?.type === 'user/message'
    if (!learner && event?.type !== 'assistant/message') continue
    const data = event.data
    if (learner && (data?.source?.kind !== 'user' || data.source.principal)) continue
    const text = textOf(learner ? data.content : data?.message?.content ?? data?.content).trim()
    // Sidebar shortcuts are submitted as user-role messages by DSH.
    if (!text || (learner && /^(?:【学习】|\[Learn\]\s)/u.test(text))) continue
    const entry = `${learner ? 'Learner' : 'Tutor'}: ${text.slice(0, 700)}`
    if (entry.length > remaining && lines.length) break
    lines.push(entry.slice(0, remaining))
    remaining -= entry.length + 1
  }
  return lines.length ? lines.reverse().join('\n') : null
}

const learnPath = /(?:^|[\\/])\.learn(?:[\\/]|$)/i
const blocked = '.learn/ holds the learning record. Use the learning tools for updates and playground/ for experiments.'

function isWithinDir(parent, candidate) {
  const rel = relative(parent, candidate)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}

function isProtectedLearnTarget(resolvedPath) {
  if (learnPath.test(resolvedPath)) return true
  const normalized = resolve(resolvedPath)
  try {
    const layout = instanceLayout()
    if (layout?.records && isWithinDir(layout.records, normalized)) return true
  } catch {}
  try {
    const topicsRoot = standaloneTopicsRoot()
    for (const base of ['topics.sqlite', 'decisions.json']) {
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        if (normalized === join(topicsRoot, base + suffix)) return true
      }
    }
  } catch {}
  return false
}

// Match dsh-fs-local's home expansion and physical parent traversal on POSIX.
// Collapsing ".." before resolving a symlink can miss its target's real parent.
function protectedPath(current, file) {
  if (file.startsWith('~/') || file.startsWith('~' + sep)) file = homedir() + file.slice(1)
  let path = process.platform === 'win32' ? resolve(current, file)
    : isAbsolute(file) ? file : current + sep + file
  if (isProtectedLearnTarget(path)) return true
  try {
    // New files and directories inherit the nearest existing ancestor's identity.
    while (!lstatSync(path, { throwIfNoEntry: false })) {
      const parent = dirname(path)
      if (parent === path) return false
      path = parent
    }
    return isProtectedLearnTarget(realpathSync.native(path))
  } catch {
    // A dangling link or unreadable ancestor cannot be safely resolved.
    return true
  }
}

function protectLearningData(ctx, exec) {
  const { name, arguments: args, agent } = exec
  if (!['write', 'edit', 'bash', 'pwsh'].includes(name)) return
  const session = agent?.session
  const current = (session && ctx.get?.('workingDirectory')?.get(session)) || session?.header?.cwd || process.cwd()
  if (name === 'write' || name === 'edit') {
    if (typeof args?.file_path === 'string' && protectedPath(current, args.file_path)) return blocked
    return
  }
  // DSH's sandbox has writable roots, no per-directory exclusions. Catch obvious
  // shell modifications only. Indirect scripts still depend on native policy and backups.
  const command = args?.command
  if (typeof command !== 'string') return
  const shellWrite = />|\b(?:rm|rmdir|mv|cp|dd|tee|touch|mkdir|truncate|chmod|chown|ln|sqlite3|install|rsync|patch|unzip|tar)\b|\bsed\s+-\w*i|\bfind\b[^\n;|&]*-(?:delete|exec|execdir)\b|\bgit\s+(?:clean|checkout|reset|restore)\b|\b(?:curl|wget)\b[^\n;|&]*(?:\s-[oO]\b|--output\b)/i
  const powershellWrite = /\b(?:(?:Set|Add|Clear)-Content|Out-File|(?:Remove|Move|New|Copy|Rename|Set)-Item)\b/i
  const scriptWrite = /\b(?:writeFileSync|writeFile|write_text|write_bytes|unlink|rename|rmSync|rmdirSync|unlinkSync|appendFileSync|appendFile|copyFileSync|copyFile|truncateSync|truncate|openSync|createWriteStream|rmtree|os\.remove|os\.unlink|DatabaseSync|sqlite3?)\b|\bopen\s*\([^)]*,\s*['"][wax]/i
  const inlineInterpreter = /\b(?:node|python3?|perl|ruby|php|bash|sh|zsh|dash)\b/i
  const targetPattern = /(?:^|\W)(?:\.learn|learner\.sqlite|topics\.sqlite|decisions\.json)(?:[\\/\s'"`.;|&)]|$)/i
  const workdir = typeof args.workdir === 'string' ? args.workdir : '.'
  const touchesProtected = targetPattern.test(command) || protectedPath(current, workdir)
  if (!shellWrite.test(command) && !powershellWrite.test(command) && !scriptWrite.test(command) && !(inlineInterpreter.test(command) && touchesProtected)) return
  if (touchesProtected) return blocked
}

const output = {
  schema: {
    type: 'object', additionalProperties: false,
    properties: { text: { type: 'string', required: true }, stats: { type: 'json' }, visual: { type: 'json' }, sources: { type: 'json' }, apprentice: { type: 'json' } },
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
  presentationMeta: (_args, value) => ({
    learnStats: value.stats,
    ...(value.visual ? { learnVisual: value.visual } : {}),
    ...(value.sources?.length ? { learnSources: value.sources } : {}),
    ...(value.apprentice ? { learnApprentice: value.apprentice } : {}),
  }),
}

function formatIsoDate(isoString) {
  return typeof isoString === 'string' && isoString.length >= 10 ? isoString.slice(0, 10) : ''
}

export async function executeReviewCommand(invocation, now = () => new Date(), decisionContext = null) {
  const session = invocation?.agent?.session
  const cwd = session?.header?.cwd
  if (!cwd || session.header.origin === 'subagent' || session.header.delegationDepth > 0) {
    return { kind: 'error', text: '请先打开学习主题。 A tutor workspace is required.' }
  }
  const signal = invocation?.signal
  if (signal?.aborted) return { kind: 'error', text: '已取消复习查询。 Review check cancelled.' }
  const current = now()
  try {
    if (detectBackend(cwd) === 'empty') {
      return { kind: 'error', text: '请先与导师设定学习目标。 Set a learning goal with your tutor first.' }
    }
    const snapshot = await withWorkspaceRead(cwd, async () => {
      const p = paths(cwd)
      const course = normalizeCourse(await readJson(p.course, null))
      if (!course) return null
      const kps = (await listKps(cwd)).map(normalizeKp)
      const reviews = await readJson(p.reviews, emptyReviews())
      const freshness = kpFreshnessMap(reviews, course, kps, current)
      return { course, kps, reviews, freshness }
    })
    if (signal?.aborted) return { kind: 'error', text: '已取消复习查询。 Review check cancelled.' }
    if (!snapshot) {
      return { kind: 'error', text: '请先与导师设定学习目标。 Set a learning goal with your tutor first.' }
    }
    const { course, kps, reviews, freshness } = snapshot
    const group = await selectInterleaveGroup({
      course,
      kps,
      reviews,
      now: current,
      limit: 5,
      signal,
      config: decisionContext?.config,
      service: decisionContext?.service,
    })
    if (signal?.aborted) return { kind: 'error', text: '已取消复习查询。 Review check cancelled.' }
    const byId = new Map(kps.map(kp => [kp.id, kp]))
    if (group.dueCount > 0) {
      const dueEntries = [...freshness.entries()]
        .filter(([, info]) => info.freshness === 'due')
        .map(([kpId, info]) => ({ kp: byId.get(kpId), info }))
        .filter(item => item.kp)
        .sort((a, b) => Date.parse(a.info.dueAt) - Date.parse(b.info.dueAt)
          || (b.info.card?.lapses ?? 0) - (a.info.card?.lapses ?? 0)
          || Number(Boolean(b.kp.capability.activeDifficulty)) - Number(Boolean(a.kp.capability.activeDifficulty))
          || (a.kp.id < b.kp.id ? -1 : a.kp.id > b.kp.id ? 1 : 0))
      const top = dueEntries.slice(0, 5)
      const lines = [`待复习 / ${group.dueCount} due`]
      for (const { kp, info } of top) {
        const date = formatIsoDate(info.dueAt)
        lines.push(`- ${kp.title}${date ? ` (${date})` : ''}`)
      }
      if (group.dueCount > top.length) lines.push(`另有待复习项 / ... and ${group.dueCount - top.length} more due.`)
      if (group.partnersFromDecisions && group.interleavePartners.length > 0) {
        lines.push(`建议对比复习 / Confusable partners: ${group.interleavePartners.map(kp => kp.title).join('、')}`)
      }
      return { kind: 'success', text: lines.join('\n') }
    }
    const upcoming = [...freshness.entries()]
      .filter(([, info]) => info.freshness !== 'due')
      .sort((a, b) => Date.parse(a[1].dueAt) - Date.parse(b[1].dueAt) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    if (upcoming.length > 0) {
      const [nextId, nextInfo] = upcoming[0]
      const nextTitle = byId.get(nextId)?.title ?? ''
      const nextDate = formatIsoDate(nextInfo.dueAt)
      return {
        kind: 'success',
        text: `已完成。下次复习 / All caught up! Next review: ${nextDate} ${nextTitle}.`,
      }
    }
    return { kind: 'success', text: '还没有复习安排。 All caught up! No reviews scheduled yet.' }
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') {
      return { kind: 'error', text: '已取消复习查询。 Review check cancelled.' }
    }
    if (error?.code === 'MIGRATION_REQUIRED') {
      return { kind: 'error', text: '请先迁移旧学习记录。 Migrate existing records before running /review.' }
    }
    return { kind: 'error', text: '无法读取学习记录。 Learning records are unavailable.' }
  }
}

export function formatTutorContextSnapshot(stats) {
  if (!stats) return ''
  const lines = [
    '当前学习状态（实时只读快照；修改路线前仍需调用 learn_map(read) 获取最新 expected）',
    `目标：${stats.goal}（${stats.domain}）`,
    `进度：已探索 ${stats.explored ?? 0}/${stats.total} · 已证实 ${stats.mastered}/${stats.total}${stats.needsRefresh > 0 ? ` · 需回访恢复 ${stats.needsRefresh}` : ''}`,
  ]
  if (stats.stage) {
    const { index, totalChapters, title, explored, mastered, total } = stats.stage
    lines.push(`当前阶段：第 ${index}/${totalChapters} 阶段「${title}」（已探索 ${explored ?? 0}/${total}，已证实 ${mastered}/${total}）`)
  }
  if (stats.current) {
    lines.push(`当前知识点：[${stats.current.id}] ${stats.current.title}（${stats.current.status}）`)
  }
  if (stats.resume) {
    const { kpId, headline, nextStep } = stats.resume
    lines.push(`续学锚点：[${kpId}] ${headline}${nextStep ? `；下一步：${nextStep}` : ''}`)
  }
  if (stats.due > 0 || stats.fading > 0) {
    lines.push(`复习：到期 ${stats.due} 项${stats.fading ? `，即将到期 ${stats.fading} 项` : ''}`)
  }
  return lines.join('\n')
}

export async function apply(ctx, config = {}) {
  const logger = ctx.logger(name)
  const legacy = {
    ...(typeof config.useDecisions === 'boolean' ? { enabled: config.useDecisions } : {}),
    ...(typeof config.decisionsIncludeRepoBlocks === 'boolean' ? { includeRepoBlocks: config.decisionsIncludeRepoBlocks } : {}),
    ...(Number.isSafeInteger(config.decisionTimeoutMs) && config.decisionTimeoutMs > 0 ? { timeoutMs: config.decisionTimeoutMs } : {}),
  }
  const currentDecisions = () => {
    const shared = ctx.get?.('learnDecisionSettings')
    if (shared && typeof shared.getConfig === 'function') return shared.getConfig(legacy)
    return {
      enabled: legacy.enabled ?? false,
      includeRepoBlocks: legacy.includeRepoBlocks ?? false,
      timeoutMs: legacy.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS,
    }
  }
  let service = null
  let reminders = null
  let titles = null

  await ctx.sessionProjections.register({
    key: 'learn-anything/stats', stateSchema: statsSchema, stateVersion: 2,
    init: () => null,
    apply(state, event) {
      if (event.type !== 'tool/result' || event.data?.meta?.learnStats === undefined) return state
      // Replayed v0.3 results predate the verified-only counters. Let the client
      // fetch a fresh snapshot instead of treating those old numbers as current.
      const parsed = statsSchema.safeParse(event.data.meta.learnStats)
      return parsed.success ? parsed.data : state
    },
    wire: { viewSchema: statsSchema, view: state => state },
  })
  ctx.systemPrompt.section({
    name: 'learn-anything:pedagogy', order: 9500, interpolate: false,
    text: readFileSync(new URL('../../prompts/pedagogy.md', import.meta.url), 'utf8'),
  })
  ctx.on?.('system-prompt/assemble', async (assembly, context, next) => {
    const header = context?.session?.header
    const cwd = header?.cwd
    if (cwd && header.origin !== 'subagent' && !(header.delegationDepth > 0)) {
      try {
        if (detectBackend(cwd) === 'sqlite') {
          const stats = await computeLearnStats(cwd)
          if (stats && assembly) {
            const existing = Array.isArray(assembly.contexts) ? assembly.contexts : []
            assembly.contexts = [
              ...existing.filter(item => item?.name !== 'learn-anything:state'),
              { name: 'learn-anything:state', text: formatTutorContextSnapshot(stats), interpolate: false },
            ]
          }
        }
      } catch (error) {
        logger.warn(`Tutor context snapshot unavailable: ${error?.message ?? error}`)
      }
    }
    return await next()
  })
  ctx.effect(() => useDecisionLogger(logger), 'learn-anything.logger')
  if (!ctx.get?.('learnDecisionSettings')) {
    ctx.effect(() => configureDecisions(currentDecisions()), 'learn-anything.config')
  }
  ctx.inject(['geminiDecisions'], scope => {
    service = scope.geminiDecisions
    scope.effect(() => useGeminiDecisions(service), 'learn-anything.geminiDecisions')
    scope.effect(() => () => { service = null }, 'learn-anything.decisions')
  })
  ctx.inject(['sessionTitle'], scope => {
    titles = scope.sessionTitle
    scope.effect(() => () => { titles = null }, 'learn-anything.titles')
  })
  ctx.inject(['schedule'], scope => {
    reminders = createReminders(scope.schedule, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })
    scope.effect(() => () => { reminders = null }, 'learn-anything.reminders')
  })
  ctx.inject(['commands'], scope => {
    scope.effect(() => scope.commands.register({
      name: 'review',
      description: '选择知识点复习 / Review a concept',
      handler: invocation => executeReviewCommand(invocation, undefined, { config: currentDecisions(), service: service ?? getGeminiDecisions() }),
    }), 'learn-anything.command-review')
  })

  registerPractice(ctx)
  registerTerminalTools(ctx, { logger })
  registerLearnNextSkill(ctx)
  ctx.tools.guard(exec => protectLearningData(ctx, exec))
  for (const tool of [...ALL_TOOLS, ...INGEST_TOOLS, ...PREREAD_TOOLS, ...APPRENTICE_TOOLS]) {
    ctx.tools.register(defineTool({
      name: tool.name, description: tool.description, parameters: tool.parameters,
      output: tool.name === 'learn_note' ? {
        ...output,
        presentationMeta: (args, value) => ({
          ...output.presentationMeta(args, value),
          ...(args.action === 'save' && args.kpId ? { learnRecord: { kpId: args.kpId } } : {}),
        }),
      } : output,
      isConcurrencySafe: args => tool.isReadOnly?.(args) ?? Boolean(tool.readOnly),
      async execute(args, exec) {
        const { signal, callId } = exec
        const session = exec.agent?.session
        const cwd = session?.header?.cwd
        if (!cwd || session.header.origin === 'subagent' || session.header.delegationDepth > 0) {
          throw new Error('A tutor workspace is required')
        }
        if (tool.name === 'learn_review' && args.action === 'record') checkPracticeEvidence(session, args)
        const decisions = currentDecisions()
        const activeService = service ?? getGeminiDecisions()
        const decisionsActive = decisions.enabled && typeof activeService?.decide === 'function'
        const env = {
          cwd, sessionId: session.id, callId, signal, now: () => new Date(), decisionsActive,
          agent: exec.agent, subagents: ctx.get?.('subagents'),
          recentDialogue: () => decisionsActive ? extractRecentTurnSnippet(session) : null,
          setReminder: reminders ? time => reminders.ensure(cwd, session.id, time, signal) : undefined,
        }
        const run = async () => {
          signal?.throwIfAborted()
          const result = await tool.execute(args, env)
          const response = typeof result === 'string' ? { text: result } : result
          const stats = response.stats === undefined ? await computeLearnStats(cwd, env.now(), { decisionsActive }) : response.stats
          let sources = response.sources
          if (tool.name === 'material_read' && !sources && Array.isArray(args?.blocks)) {
            const refs = args.blocks.map(block => {
              const clean = String(block ?? '').trim()
              return /^\d+$/.test(clean) && args.materialId ? `${args.materialId}#${clean}` : clean
            })
            const resolved = await resolveSourceTargets(cwd, refs)
            sources = Object.entries(resolved).map(([ref, target]) => ({ ref, ...target }))
          }
          signal?.throwIfAborted()
          return { ...response, stats, ...(sources?.length ? { sources } : {}) }
        }
        const result = await withDecisionConfig({ ...decisions, service: activeService, logger }, () =>
          withToolTransaction(tool, args, cwd, run))
        // Host side effects follow successful commits only.
        if (result.didSaveGoal && titles) {
          try { titleAfterGoal(titles, session, result.didSaveGoal) }
          catch (error) { logger.warn(`Session title unavailable: ${error.message}`) }
        }
        return {
          text: result.text,
          stats: result.stats,
          ...(result.visual ? { visual: result.visual } : {}),
          ...(result.sources?.length ? { sources: result.sources } : {}),
          ...(result.apprentice ? { apprentice: result.apprentice } : {}),
        }
      },
    }))
  }
}
