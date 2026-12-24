/**
 * Bounded subagent pre-reader with deterministic TOC fallback for long ingested
 * materials. Produces an outline and a 2–4 node first rolling stage only; never
 * replaces reading primary blocks via `material_read`.
 * @module learn-anything/preread
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { formatBlockCitation, loadMaterial, readMaterialJson } from './ingest.js'
import { rankPrereadBlocks } from './decision.js'
import { paths, withWorkspaceRead } from './store.js'

const MAX_PROMPT_CHARS = 18000
const DEFAULT_MAX_NODES = 3
const MIN_NODES = 2
const MAX_NODES = 4
const DEFAULT_TIMEOUT_MS = 45_000

const WARNING_LINE =
  '注意：以上只是滚动小路线第 1 阶段的规划草稿。正式讲解或引用材料观点前，必须先用 material_read 读取对应原块，禁止直接把预读摘要当作原文或直接复述给学习者。'

export const PREREAD_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overview', 'sections', 'firstStageDraft'],
  properties: {
    overview: { type: 'string' },
    sections: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'blockRefs', 'summary'],
        properties: {
          title: { type: 'string' },
          blockRefs: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string' },
        },
      },
    },
    firstStageDraft: {
      type: 'object',
      additionalProperties: false,
      required: ['stageTitle', 'rationale', 'nodes'],
      properties: {
        stageTitle: { type: 'string' },
        rationale: { type: 'string' },
        nodes: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'sourceRefs', 'goal'],
            properties: {
              title: { type: 'string' },
              sourceRefs: { type: 'array', items: { type: 'string' } },
              goal: { type: 'string' },
            },
          },
        },
      },
    },
  },
}

const oneLine = value => String(value ?? '').replace(/[\r\n]+/g, ' ').trim()

function clampNodes(value) {
  if (value === undefined || value === null || !Number.isFinite(Number(value))) return DEFAULT_MAX_NODES
  return Math.max(MIN_NODES, Math.min(MAX_NODES, Math.trunc(Number(value))))
}

function dedupeStrings(items) {
  if (!Array.isArray(items)) return []
  const seen = new Set()
  const out = []
  for (const item of items) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function baseSectionTitle(title) {
  return oneLine(title).replace(/（\d+\/\d+）.*$/, '').trim() || oneLine(title)
}

function focusTerms(focus) {
  const clean = oneLine(focus).toLowerCase()
  if (!clean) return []
  const tokens = clean
    .split(/[\s,，。；;、/|:：()（）[\]【】]+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2)
  if (!tokens.includes(clean) && clean.length >= 2) tokens.unshift(clean)
  return [...new Set(tokens)]
}

function scoreFocusMatch(blockMeta, blockText, terms) {
  if (!terms.length) return 0
  const title = `${oneLine(blockMeta?.title)} ${oneLine(blockMeta?.loc)}`.toLowerCase()
  const body = String(blockText ?? '').toLowerCase()
  let score = 0
  for (const term of terms) {
    if (title.includes(term)) score += 3
    else if (body.includes(term)) score += 1
  }
  return score
}

function excerptLine(text, maxChars = 140) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean
}

function clusterSections(meta, blocksByN) {
  const metaBlocks = Array.isArray(meta?.blocks) ? meta.blocks : []
  if (!metaBlocks.length) return []

  const groups = []
  for (const b of metaBlocks) {
    const base = baseSectionTitle(b.title)
    const last = groups.at(-1)
    if (last && last.base === base) last.blocks.push(b)
    else groups.push({ base, blocks: [b] })
  }

  let clusters = groups
  if (groups.length > 6) {
    const target = Math.min(6, Math.max(3, Math.ceil(metaBlocks.length / Math.max(1, Math.ceil(metaBlocks.length / 6)))))
    clusters = []
    const step = Math.ceil(groups.length / target)
    for (let i = 0; i < groups.length; i += step) {
      const slice = groups.slice(i, i + step)
      const combined = slice.flatMap(g => g.blocks)
      const firstTitle = slice[0].base
      const lastTitle = slice.at(-1).base
      clusters.push({
        base: slice.length === 1 || firstTitle === lastTitle ? firstTitle : `${firstTitle} — ${lastTitle}`,
        blocks: combined,
      })
    }
  } else if (groups.length < 3 && metaBlocks.length >= 3) {
    // Split oversized single/dual chapter runs into 3–6 coarse readable chunks.
    const target = Math.min(6, Math.max(3, Math.min(metaBlocks.length, 4)))
    clusters = []
    const step = Math.ceil(metaBlocks.length / target)
    for (let i = 0; i < metaBlocks.length; i += step) {
      const chunk = metaBlocks.slice(i, i + step)
      clusters.push({
        base: oneLine(chunk[0].title) || `第 ${chunk[0].n}–${chunk.at(-1).n} 块`,
        blocks: chunk,
      })
    }
  }

  return clusters.map(cluster => {
    const refs = cluster.blocks.map(b => `${meta.id}#${b.n}`)
    const first = cluster.blocks[0]
    const snippet = excerptLine(blocksByN.get(first.n)?.text, 120)
    const locs = [...new Set(cluster.blocks.map(b => oneLine(b.loc)).filter(Boolean))]
    const locNote = locs.length ? `（${locs[0]}${locs.length > 1 ? `..${locs.at(-1)}` : ''}）` : ''
    const titleList = [...new Set(cluster.blocks.map(b => baseSectionTitle(b.title)).filter(Boolean))].slice(0, 3)
    const summaryParts = [`涵盖 ${cluster.blocks.length} 块${locNote}`]
    if (titleList.length > 1) summaryParts.push(`涉及 ${titleList.join('、')}`)
    if (snippet) summaryParts.push(`首段线索：${snippet}`)
    return {
      title: cluster.base || `第 ${first.n} 块`,
      blockRefs: refs,
      summary: summaryParts.join('；'),
    }
  })
}

/**
 * Deterministic TOC-based pre-read fallback when subagents are unavailable,
 * lack `spawn`, fail, or time out.
 */
export function buildLocalPrereadDraft(meta, blocks, { focus, maxNodes = DEFAULT_MAX_NODES, focusBlockIndices = null } = {}) {
  const metaBlocks = Array.isArray(meta?.blocks) ? meta.blocks : []
  const blocksByN = new Map((Array.isArray(blocks) ? blocks : []).map(b => [b?.n, b]))
  const targetNodes = clampNodes(maxNodes)
  const focusClean = oneLine(focus)
  const terms = focusTerms(focusClean)
  const semanticIndices = Array.isArray(focusBlockIndices)
    ? focusBlockIndices.filter(i => Number.isInteger(i) && i >= 0 && i < metaBlocks.length)
    : []

  const sections = clusterSections(meta, blocksByN)
  const scored = metaBlocks.map((b, index) => ({
    block: b,
    index,
    score: scoreFocusMatch(b, blocksByN.get(b.n)?.text, terms),
  }))
  const semanticEntries = semanticIndices.map(index => scored[index]).filter(Boolean)
  const matched = scored.filter(entry => entry.score > 0)
  const ordered = semanticEntries.length > 0
    ? [...semanticEntries, ...matched.filter(entry => !semanticIndices.includes(entry.index)).sort((a, b) => b.score - a.score || a.index - b.index)]
    : matched.length > 0
      ? [...matched].sort((a, b) => b.score - a.score || a.index - b.index)
      : scored

  const nodeCount = Math.min(targetNodes, metaBlocks.length)
  const chosen = ordered.slice(0, nodeCount)
  if ((semanticEntries.length > 0 || matched.length > 0) && chosen.length < nodeCount) {
    const used = new Set(chosen.map(c => c.block.n))
    for (const entry of scored) {
      if (chosen.length >= nodeCount) break
      if (!used.has(entry.block.n)) {
        used.add(entry.block.n)
        chosen.push(entry)
      }
    }
  }

  const nodes = chosen.map(({ block }) => {
    const title = oneLine(block.title) || `第 ${block.n} 块`
    const ref = `${meta.id}#${block.n}`
    const goal = focusClean
      ? `结合「${focusClean}」读懂「${title}」的核心要点，并用自己的话复述或验证一个最小例子。`
      : `掌握「${title}」的核心概念与适用边界，并用自己的话举出一个最小例子验证。`
    return {
      title,
      sourceRefs: [ref],
      goal,
    }
  })

  const sectionNames = sections.slice(0, 4).map(s => s.title).join('、')
  const overview = metaBlocks.length === 0
    ? `材料《${meta?.title || meta?.id}》当前没有可读分块。`
    : `材料《${meta.title || meta.id}》（${meta.kind || 'text'}，共 ${metaBlocks.length} 块、约 ${meta.chars ?? 0} 字）按目录大致覆盖 ${sections.length} 个区块${sectionNames ? `（如 ${sectionNames}）` : ''}。以下基于目录生成第 1 阶段滚动起步草案。`

  const stageTitle = focusClean
    ? `聚焦「${focusClean.slice(0, 40)}」的起步阶段`
    : nodes.length
      ? `从「${nodes[0].title.slice(0, 36)}」起步`
      : '第 1 阶段起步'

  const rationale = semanticEntries.length > 0
    ? `已结合语义相关性筛选「${focusClean}」，先挑出 ${nodes.length} 个最直接相关的起步节点，学通后再按需展开后续章节。`
    : matched.length > 0
      ? `目录与片段关键词优先匹配「${focusClean}」，先挑出 ${nodes.length} 个最直接相关的起步节点，学通后再按需展开后续章节。`
      : `遵循滚动小路线原则，先从材料开篇最基础的 ${nodes.length} 个节点切入，避免一次铺开全书大纲。`

  return {
    overview,
    sections,
    firstStageDraft: {
      stageTitle,
      rationale,
      nodes,
    },
  }
}

/**
 * Validate and sanitize subagent pre-read output, strictly filtering every
 * blockRef/sourceRef against actual `meta.blocks` IDs so hallucinated refs never pass.
 */
export function sanitizePrereadOutput(raw, meta, maxNodes = DEFAULT_MAX_NODES) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const validRefs = new Set((Array.isArray(meta?.blocks) ? meta.blocks : []).map(b => `${meta.id}#${b.n}`))
  const overview = typeof raw.overview === 'string' ? raw.overview.trim() : ''
  if (!overview) return null

  const draft = raw.firstStageDraft
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return null

  const cap = clampNodes(maxNodes)
  const rawNodes = Array.isArray(draft.nodes) ? draft.nodes : []
  const nodes = []
  for (const item of rawNodes) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    const goal = typeof item.goal === 'string' ? item.goal.trim() : ''
    if (!title || !goal) continue
    const sourceRefs = dedupeStrings(item.sourceRefs).filter(ref => validRefs.has(ref))
    nodes.push({ title, sourceRefs, goal })
    if (nodes.length >= cap) break
  }
  if (nodes.length === 0) return null

  const rawSections = Array.isArray(raw.sections) ? raw.sections : []
  const sections = []
  for (const sec of rawSections) {
    if (!sec || typeof sec !== 'object' || Array.isArray(sec)) continue
    const title = typeof sec.title === 'string' ? sec.title.trim() : ''
    const summary = typeof sec.summary === 'string' ? sec.summary.trim() : ''
    if (!title || !summary) continue
    const blockRefs = dedupeStrings(sec.blockRefs).filter(ref => validRefs.has(ref))
    sections.push({ title, blockRefs, summary })
    if (sections.length >= 12) break
  }

  const stageTitle = typeof draft.stageTitle === 'string' && draft.stageTitle.trim()
    ? draft.stageTitle.trim()
    : '第 1 阶段'
  const rationale = typeof draft.rationale === 'string' ? draft.rationale.trim() : ''

  return {
    overview,
    sections,
    firstStageDraft: {
      stageTitle,
      rationale,
      nodes,
    },
  }
}

function selectSampleBlocks(metaBlocks, blocksByN, focus, focusBlockIndices = null) {
  if (!metaBlocks.length) return []
  const terms = focusTerms(focus)
  const pickedIndices = new Set()
  // Always seed the opening blocks.
  for (let i = 0; i < Math.min(3, metaBlocks.length); i++) pickedIndices.add(i)
  // Prefer semantic focus-ranked blocks when available.
  const semantic = Array.isArray(focusBlockIndices)
    ? focusBlockIndices.filter(i => Number.isInteger(i) && i >= 0 && i < metaBlocks.length).slice(0, 4)
    : []
  for (const idx of semantic) pickedIndices.add(idx)
  // Include top lexical focus-matching blocks if focus was provided and slots remain.
  if (terms.length && semantic.length < 4) {
    const scored = metaBlocks
      .map((b, i) => ({ i, score: scoreFocusMatch(b, blocksByN.get(b.n)?.text, terms) }))
      .filter(item => item.score > 0 && !pickedIndices.has(item.i))
      .sort((a, b) => b.score - a.score || a.i - b.i)
    for (const item of scored.slice(0, 4 - semantic.length)) pickedIndices.add(item.i)
  }
  // Spread remaining sample slots across the material up to 12 total samples.
  const targetSamples = Math.min(12, metaBlocks.length)
  for (let k = 0; k < targetSamples && pickedIndices.size < targetSamples; k++) {
    const idx = Math.min(metaBlocks.length - 1, Math.floor((k * metaBlocks.length) / targetSamples))
    pickedIndices.add(idx)
  }
  return [...pickedIndices].sort((a, b) => a - b).map(i => metaBlocks[i])
}

/**
 * Build a strictly bounded (`<= 18000` chars) prompt for the read-only pre-reader
 * subagent containing metadata, TOC, and sampled excerpts.
 */
export function buildPrereadPrompt(meta, blocks, { focus, maxNodes, focusBlockIndices } = {}) {
  const targetNodes = clampNodes(maxNodes)
  const metaBlocks = Array.isArray(meta?.blocks) ? meta.blocks : []
  const blocksByN = new Map((Array.isArray(blocks) ? blocks : []).map(b => [b?.n, b]))
  const focusClean = oneLine(focus).slice(0, 300)

  const headerLines = [
    'You are a read-only material pre-reader for an interactive learning tutor.',
    'Analyze ONLY the material text included below; do NOT call shell, filesystem, web, or subagent tools.',
    `Produce a concise overview, 3–8 section clusters, and ONLY the first rolling stage (firstStageDraft with 2–${targetNodes} starter nodes — never a whole-book syllabus).`,
    'Only cite exact block IDs from the Table of Contents below (format `<materialId>#<n>`); never invent block IDs.',
    'Return ONLY a single raw JSON object (no Markdown fences, no extra text): {"overview":"string","sections":[{"title":"string","blockRefs":["id#n"],"summary":"string"}],"firstStageDraft":{"stageTitle":"string","rationale":"string","nodes":[{"title":"string","sourceRefs":["id#n"],"goal":"string"}]}}.',
    '',
    '## Material Metadata',
    `- id: ${meta?.id ?? ''}`,
    `- title: ${oneLine(meta?.title || meta?.id).slice(0, 200)}`,
    `- kind: ${oneLine(meta?.kind || 'unknown')}`,
    `- blocks: ${metaBlocks.length}`,
    `- chars: ${meta?.chars ?? 0}`,
    ...(focusClean ? [`- learnerFocus: ${focusClean}`] : []),
    '',
  ]
  const header = headerLines.join('\n')

  const tocHeader = '## Table of Contents\n'
  const excerptHeader = '\n## Sampled Block Excerpts\n'
  const remainingTotal = Math.max(0, MAX_PROMPT_CHARS - header.length - tocHeader.length - excerptHeader.length - 120)
  const tocBudget = Math.min(7500, Math.floor(remainingTotal * 0.5))

  const tocLines = []
  let tocUsed = 0
  let omittedToc = 0
  for (let i = 0; i < metaBlocks.length; i++) {
    const b = metaBlocks[i]
    const loc = b.loc ? ` (${oneLine(b.loc).slice(0, 60)})` : ''
    const row = `- ${meta.id}#${b.n} ${oneLine(b.title).slice(0, 120)}${loc}`
    if (tocUsed + row.length + 1 > tocBudget && tocLines.length > 0) {
      omittedToc = metaBlocks.length - i
      break
    }
    tocLines.push(row)
    tocUsed += row.length + 1
  }
  if (omittedToc > 0) tocLines.push(`... (${omittedToc} more blocks omitted from TOC)`)
  const tocSection = tocHeader + tocLines.join('\n') + '\n'

  const sampleBlocks = selectSampleBlocks(metaBlocks, blocksByN, focusClean, focusBlockIndices)
  let excerptBudget = Math.max(0, MAX_PROMPT_CHARS - header.length - tocSection.length - excerptHeader.length - 32)
  const excerptBlocks = []
  if (sampleBlocks.length > 0 && excerptBudget > 80) {
    const perBlockCap = Math.min(900, Math.max(120, Math.floor(excerptBudget / sampleBlocks.length) - 48))
    for (const b of sampleBlocks) {
      const fullText = String(blocksByN.get(b.n)?.text ?? '').trim()
      if (!fullText) continue
      const titleLine = `### ${meta.id}#${b.n} ${oneLine(b.title).slice(0, 100)}\n`
      const maxBody = Math.min(perBlockCap, excerptBudget - titleLine.length - 8)
      if (maxBody <= 40) break
      const snippet = fullText.length > maxBody ? `${fullText.slice(0, maxBody - 1)}…` : fullText
      const entry = `${titleLine}${snippet}\n`
      if (entry.length > excerptBudget) break
      excerptBlocks.push(entry)
      excerptBudget -= entry.length + 1
    }
  }

  const prompt = `${header}${tocSection}${excerptBlocks.length ? `${excerptHeader}${excerptBlocks.join('\n')}` : ''}`
  return prompt.length <= MAX_PROMPT_CHARS ? prompt : prompt.slice(0, MAX_PROMPT_CHARS)
}

function abortReason(signal, fallbackError) {
  if (signal?.reason instanceof Error) return signal.reason
  if (signal?.reason !== undefined) return new DOMException(String(signal.reason), 'AbortError')
  if (fallbackError?.name === 'AbortError') return fallbackError
  return new DOMException('Pre-read cancelled', 'AbortError')
}

function extractCandidate(settled) {
  if (!settled || typeof settled !== 'object') return null
  if (settled.structured !== undefined && settled.structured !== null) return settled.structured
  if (settled.structuredOutput !== undefined && settled.structuredOutput !== null) return settled.structuredOutput

  let rawText
  if (typeof settled.output === 'string') {
    rawText = settled.output
  } else if (Array.isArray(settled.output)) {
    const joined = settled.output
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
      .trim()
    if (joined) rawText = joined
  }
  if (!rawText) return null
  const unwrapped = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  try {
    return JSON.parse(unwrapped)
  } catch {}
  const start = unwrapped.indexOf('{')
  const end = unwrapped.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(unwrapped.slice(start, end + 1))
  } catch {
    return null
  }
}

function buildPrereadCandidates(metaBlocks, blocksByN, focus) {
  const cap = 20
  const terms = focusTerms(focus)
  const picked = []
  const seen = new Set()
  const pushIndex = index => {
    if (seen.has(index) || index < 0 || index >= metaBlocks.length || picked.length >= cap) return
    seen.add(index)
    const block = metaBlocks[index]
    picked.push({
      index,
      title: block.title,
      loc: block.loc,
      text: blocksByN.get(block.n)?.text ?? '',
    })
  }
  if (terms.length) {
    const scored = metaBlocks
      .map((b, i) => ({ i, score: scoreFocusMatch(b, blocksByN.get(b.n)?.text, terms) }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score || a.i - b.i)
    for (const item of scored) {
      pushIndex(item.i)
      if (picked.length >= cap) return picked
    }
  }
  const target = Math.min(cap, metaBlocks.length)
  for (let k = 0; k < target && picked.length < cap; k++) {
    const idx = Math.min(metaBlocks.length - 1, Math.floor((k * metaBlocks.length) / target))
    pushIndex(idx)
  }
  for (let i = 0; i < metaBlocks.length && picked.length < cap; i++) pushIndex(i)
  return picked
}

/**
 * Run a bounded read-only subagent pre-read using DSH's `spawn` provider,
 * falling back deterministically to the local TOC draft whenever subagents are
 * unavailable, fail, time out, or produce invalid output.
 */
export async function runSubagentPreread({
  subagents,
  agent,
  cwd,
  meta,
  blocks,
  focus,
  maxNodes = DEFAULT_MAX_NODES,
  signal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  decisionService,
  decisionConfig,
}) {
  if (signal?.aborted) throw abortReason(signal)
  const targetNodes = clampNodes(maxNodes)
  const metaBlocks = Array.isArray(meta?.blocks) ? meta.blocks : []
  const blocksByN = new Map((Array.isArray(blocks) ? blocks : []).map(b => [b?.n, b]))
  const focusBlockIndices = focus?.trim() && metaBlocks.length > 1
    ? await rankPrereadBlocks({
        focus,
        materialKind: meta?.kind,
        candidates: buildPrereadCandidates(metaBlocks, blocksByN, focus),
        limit: 4,
        signal,
        ...(decisionService !== undefined ? { service: decisionService } : {}),
        ...(decisionConfig !== undefined ? { config: decisionConfig } : {}),
      })
    : null

  const fallback = reason => ({
    mode: 'local_fallback',
    reason,
    draft: buildLocalPrereadDraft(meta, blocks, { focus, maxNodes: targetNodes, focusBlockIndices }),
  })

  if (
    !subagents ||
    typeof subagents.startActivation !== 'function' ||
    !agent ||
    agent.session?.header?.origin === 'subagent' ||
    agent.session?.header?.delegationDepth > 0
  ) {
    return fallback('subagents_unavailable')
  }

  if (typeof subagents.getProvider === 'function') {
    const provider = subagents.getProvider('spawn')
    if (!provider) {
      return fallback('subagents_unavailable')
    }
  }

  const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const timeoutController = new AbortController()
  const timer = setTimeout(() => {
    timeoutController.abort(new DOMException('Pre-read timed out', 'TimeoutError'))
  }, effectiveTimeout)

  const combined = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal
  const { promise: aborted, resolve: onAbort } = Promise.withResolvers()
  if (combined.aborted) onAbort()
  else combined.addEventListener('abort', onAbort, { once: true })

  let activation = null
  let finished = false
  const disposeActivation = async target => {
    if (!target || typeof target.dispose !== 'function') return
    await target.dispose().catch(() => {})
  }

  try {
    const promptText = buildPrereadPrompt(meta, blocks, { focus, maxNodes: targetNodes, focusBlockIndices })
    const parentDepth = Number.isSafeInteger(agent.session?.header?.delegationDepth)
      ? agent.session.header.delegationDepth
      : 0
    const startPromise = Promise.resolve(
      subagents.startActivation({
        provider: 'spawn',
        label: `Pre-read: ${String(meta.title || meta.id).slice(0, 48)}`,
        delivery: 'caller',
        parent: agent,
        cwd,
        childId: randomUUID(),
        maxDepth: Math.max(1, parentDepth + 1),
        signal: combined,
        prompt: [{ type: 'text', text: promptText }],
      }),
    ).then(started => {
      if (finished) {
        void disposeActivation(started)
        return null
      }
      activation = started
      return started
    })
    startPromise.catch(() => {})

    const started = await Promise.race([
      startPromise,
      aborted.then(() => { throw combined.reason ?? new DOMException('Aborted', 'AbortError') }),
    ])
    if (!started) {
      if (signal?.aborted) throw abortReason(signal)
      return fallback('timeout')
    }

    const settled = await Promise.race([
      Promise.resolve(started.result),
      aborted.then(() => { throw combined.reason ?? new DOMException('Aborted', 'AbortError') }),
    ])

    if (signal?.aborted) throw abortReason(signal)
    if (timeoutController.signal.aborted) return fallback('timeout')
    if (settled?.stopReason === 'aborted') return fallback('subagent_aborted')
    if (settled?.stopReason && !['completed', 'end_turn', 'stop'].includes(settled.stopReason)) {
      return fallback('subagent_error')
    }

    const candidate = extractCandidate(settled)
    const sanitized = sanitizePrereadOutput(candidate, meta, targetNodes)
    if (sanitized) {
      return {
        mode: 'subagent',
        provider: 'spawn',
        draft: sanitized,
      }
    }
    return fallback('invalid_subagent_output')
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal, error)
    if (timeoutController.signal.aborted || error?.name === 'TimeoutError') {
      return fallback('timeout')
    }
    const reason = error?.code === 'NO_PROVIDER' || error?.code === 'UNSUPPORTED_CAPABILITY'
      ? 'subagents_unavailable'
      : 'subagent_error'
    return fallback(reason)
  } finally {
    finished = true
    clearTimeout(timer)
    combined.removeEventListener('abort', onAbort)
    await disposeActivation(activation)
  }
}

/**
 * Format pre-read output with human-readable citations and the mandatory warning
 * requiring `material_read` before teaching or citing material claims.
 */
export function formatPrereadText(meta, result) {
  const draft = result?.draft ?? result
  const blocksByRef = new Map((Array.isArray(meta?.blocks) ? meta.blocks : []).map(b => [`${meta.id}#${b.n}`, b]))
  const cite = ref => {
    const block = blocksByRef.get(ref)
    return block ? `${formatBlockCitation(meta, block)} [${ref}]` : `[${ref}]`
  }

  const modeLabel = result?.mode === 'subagent'
    ? `subagent (${result.provider || 'spawn'})`
    : `TOC fallback${result?.reason ? ` (${result.reason})` : ''}`

  const lines = [
    `材料预读 · 《${oneLine(meta?.title || meta?.id)}》（${oneLine(meta?.kind || 'text')}，${meta?.blocks?.length ?? 0} 块）`,
    `Mode: ${modeLabel}`,
    '',
    `Overview: ${draft.overview}`,
  ]

  if (Array.isArray(draft.sections) && draft.sections.length > 0) {
    lines.push('', 'Sections:')
    for (const section of draft.sections) {
      const refs = section.blockRefs?.length ? `（${section.blockRefs.map(cite).join('、')}）` : ''
      lines.push(`- ${section.title}${refs}：${section.summary}`)
    }
  }

  const first = draft.firstStageDraft
  lines.push('', `First Stage Draft: ${first.stageTitle}`)
  if (first.rationale) lines.push(`Rationale: ${first.rationale}`)
  first.nodes.forEach((node, index) => {
    const refs = node.sourceRefs?.length ? `（参考：${node.sourceRefs.map(cite).join('、')}）` : ''
    lines.push(`${index + 1}. ${node.title} — ${node.goal}${refs}`)
  })

  lines.push('', WARNING_LINE)
  return lines.join('\n')
}

export const materialPreread = {
  name: 'material_preread',
  description:
    'Inspect a long ingested material via a child pre-reader (or TOC fallback when subagents are unavailable) to draft an outline and a 2–4 node first rolling stage. Planning aid only: always call material_read before explaining or citing material claims.',
  parameters: {
    materialId: { type: 'string', required: true, description: 'Imported material id from material_list or ingest_material' },
    focus: { type: 'string', description: 'Optional learner goal or topic focus for the first stage' },
    maxNodes: { type: 'integer', description: 'Target number of starter nodes (2-4, default 3)' },
  },
  readOnly: true,
  managesTransaction: true,
  async execute(args, env) {
    env.signal?.throwIfAborted?.()
    const materialId = typeof args.materialId === 'string' ? args.materialId.trim() : ''
    if (!materialId) throw new Error('materialId is required')
    const maxNodes = clampNodes(args.maxNodes)

    const { meta, blocks } = await withWorkspaceRead(env.cwd, async () => {
      const loadedMeta = await loadMaterial(env.cwd, materialId)
      const loadedBlocks = await readMaterialJson(env.cwd, join(paths(env.cwd).material(loadedMeta.id), 'blocks.json'), [])
      return {
        meta: loadedMeta,
        blocks: Array.isArray(loadedBlocks) ? loadedBlocks : [],
      }
    })

    env.signal?.throwIfAborted?.()
    const res = await runSubagentPreread({
      subagents: env.subagents,
      agent: env.agent,
      cwd: env.cwd,
      meta,
      blocks,
      focus: args.focus,
      maxNodes,
      signal: env.signal,
    })
    return formatPrereadText(meta, res)
  },
}
