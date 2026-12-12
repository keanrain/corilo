import * as store from './store.js'
import { clean, factsWithIds, QUESTION_TYPES, verified } from './mastery.js'

export const RETRY_LABEL = {
  pending: '待复查', assisted: '辅助后做对', independent: '已独立通过一次', unconfirmed: '未确认',
}

function activeTargets(course, kps) {
  // A single-point export can supply just its KP. Workspace lookups always require a course.
  const outline = course && new Set(course.chapters.flatMap((chapter) => chapter.kpIds))
  const targets = new Map()
  for (const kp of kps) {
    if (kp.skipped || (outline && !outline.has(kp.id))) continue
    const info = kp.kind === 'information'
    const ids = new Set((info ? factsWithIds(kp) : kp.models ?? []).map((entry) => entry.id).filter(Boolean))
    targets.set(kp.id, { info, ids })
  }
  return (record) => {
    const target = targets.get(record.kpId)
    if (!target || !record.id) return null
    if (!target.info) return !record.factId && target.ids.has(record.modelId) ? record : null
    const factId = record.factId ?? (target.ids.size === 1 ? 'fact-1' : undefined)
    return !record.modelId && target.ids.has(factId) ? { ...record, factId } : null
  }
}

// Some old snapshots used null for the unused id. A new attempt omits it.
const sameTarget = (a, b) => a.kpId === b.kpId &&
  (a.modelId ?? null) === (b.modelId ?? null) && (a.factId ?? null) === (b.factId ?? null)
const mistake = (record) => record.verdict === 'wrong' || record.verdict === 'partial'

// Older v1 evidence predates the extra source ID. A conflicting ID is never usable.
const matchesSource = (record) => record.evidence?.retryOf === undefined || record.evidence.retryOf === record.retryOf

export function retryStatus(record) {
  if (!verified(record) || !matchesSource(record)) return 'unconfirmed'
  if (mistake(record)) return 'pending'
  if (!record.retryOf || record.verdict !== 'correct' || !Number.isInteger(record.hintsUsed) || record.hintsUsed < 0) return 'unconfirmed'
  if (record.hintsUsed > 0) return 'assisted'
  if (!clean(record)) return 'pending'
  if (record.factId) return record.questionType === 'recall' ? 'independent' : 'unconfirmed'
  return record.novel === true && QUESTION_TYPES.includes(record.questionType) && record.questionType !== 'recall'
    ? 'independent' : 'unconfirmed'
}

/** Fold append-ordered attempts into one read-only projection per mistake. A retry
 * may point to the original or to any wrong/partial attempt in that chain. */
function foldRetries(records, course, kps) {
  const active = activeTargets(course, kps)
  const byMistake = new Map()
  const chains = []
  for (const [index, entry] of records.entries()) {
    const record = active(entry)
    if (!record || !matchesSource(record) || (!mistake(record) && record.verdict !== 'correct')) continue
    const parent = byMistake.get(record.retryOf)
    const linked = parent && parent.status !== 'independent' && sameTarget(parent.original, record)
    if (!linked && !mistake(record)) continue
    const chain = linked ? parent : { original: record, highConfidence: false }
    if (!linked) chains.push(chain)
    if (mistake(record)) byMistake.set(record.id, chain)
    if (record.verdict === 'wrong' && record.confidence === 'sure' && verified(record)) chain.highConfidence = true
    chain.index = index
    chain.latest = record
    chain.status = retryStatus(record)
  }
  return { chains, byMistake }
}

export function retryChains(records, course, kps) {
  const { chains } = foldRetries(records, course, kps)
  return chains.sort((a, b) => Date.parse(b.latest.at) - Date.parse(a.latest.at) || b.index - a.index)
    .map(({ index, ...chain }) => chain)
}

async function context(cwd) {
  const p = store.paths(cwd)
  const [course, kps, records] = await Promise.all([
    store.readJson(p.course, null), store.listKps(cwd), store.readJsonl(p.verifications),
  ])
  return { course, kps, records }
}

/** Read an original mistake without changing its historical record. */
export async function loadRetry(cwd, id, target) {
  const { course, kps, records } = await context(cwd)
  const record = records.find((entry) => entry.id === id)
  const active = course && record && mistake(record) && matchesSource(record) && activeTargets(course, kps)(record)
  if (!active) throw new Error('retryOf must identify an active wrong or partial verification')
  // A saved card may outlive a successful attempt in another session.
  if (foldRetries(records, course, kps).byMistake.get(id)?.status === 'independent') {
    throw new Error('This retry already passed independently. Refresh the correction before continuing.')
  }
  if (target && !sameTarget(active, target)) {
    throw new Error('retryOf must have the same kpId, modelId and factId as this question')
  }
  return active
}

/** Keep the original IDs stable across attempts. Only a verified independent retry closes a chain. */
export async function listMistakeChains(cwd, { kpId, retryOf, limit = 10 } = {}) {
  const { course, kps, records } = await context(cwd)
  if (!course) return []
  return retryChains(records, course, kps)
    .filter(({ original, status }) => status !== 'independent' && (!kpId || original.kpId === kpId) && (retryOf === undefined || original.id === retryOf))
    .slice(0, Number.isInteger(limit) ? Math.min(30, Math.max(1, limit)) : 10)
}

export async function listMistakes(cwd, options) {
  return (await listMistakeChains(cwd, options)).map(({ original }) => original)
}

export function sameQuestion(a, b) {
  return a.replace(/\s+/gu, '') === b.replace(/\s+/gu, '')
}
