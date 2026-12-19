/** A review is one atomic learner update, with optional decisions outside the
 * workspace queue. Never reuse a pre-decision snapshot for a write.
 */
import { randomUUID } from 'node:crypto'
import * as store from '../store.js'
import {
  EVIDENCE_KINDS, EVIDENCE_SOURCES, ASSISTANCE_LEVELS, RECALL_GRADES, LIMITS,
  canonicalHash, normalizeCourse, normalizeKp, mergeKpForWrite, assessEvidence,
  validateArtifactPath, applyLearnerPatch, patchLearnerProfile, kpFreshnessMap, computeLearnStats,
} from '../model.js'
import { emptyReviews, grade, reviewRating, selectInterleaveGroup } from '../review.js'
import { verifyHonesty } from '../decision.js'
import { getDecisionConfig, getGeminiDecisions } from '../gemini-service.js'

function check(valid, message) {
  if (!valid) throw Object.assign(new Error(message), { status: 400, code: 'INVALID_REQUEST' })
}

function fingerprint(sessionId, { kpId, kind, source, assistance, recall, summary, artifact }) {
  return canonicalHash([sessionId ?? '', kpId, kind, source, assistance, recall, summary, artifact ?? ''])
}

function parseRecord(args, env) {
  const { kpId, kind, source = 'tutor_observation', assistance = kind === 'guided' ? 'hint' : 'none',
    recall = 'none', artifact, summary, activeDifficulty, watchout } = args
  try { store.safeId(kpId) } catch { check(false, 'Invalid kpId') }
  check(EVIDENCE_KINDS.includes(kind), 'Invalid kind')
  check(EVIDENCE_SOURCES.includes(source), 'Invalid source')
  check(ASSISTANCE_LEVELS.includes(assistance), 'Invalid assistance')
  check(RECALL_GRADES.includes(recall) && !(kind === 'recall' && recall === 'none'), 'Recall requires a recall grade')
  check(typeof summary === 'string' && summary.trim() && summary.length <= 400, 'Expected 1–400 characters in summary')
  if (artifact !== undefined) validateArtifactPath(artifact)
  if (activeDifficulty !== undefined) check(typeof activeDifficulty === 'string' && activeDifficulty.length <= LIMITS.activeDifficulty, 'Invalid activeDifficulty')
  if (watchout !== undefined) check(typeof watchout === 'string' && watchout.trim() && watchout.length <= LIMITS.profileItem, 'Invalid watchout')
  let { requestId } = args
  if (requestId !== undefined) {
    check(typeof requestId === 'string' && /^[a-zA-Z0-9_.:-]{1,120}$/.test(requestId), 'Invalid requestId')
  } else if (env.callId && !/^call-\d+$/.test(env.callId)) {
    // DSH's generated call-<index> restarts on each message. For those calls
    // use the fingerprint window, reserving persistent IDs for stable calls.
    requestId = 'call:' + canonicalHash([env.sessionId ?? '', env.callId])
  }
  const event = { kind, source, assistance, recall, summary: summary.trim(),
    ...(artifact ? { artifact } : {}), ...(requestId ? { requestId } : {}) }
  event.dedupeKey = fingerprint(env.sessionId, { kpId, ...event })
  return { kpId, event, activeDifficulty, watchout: watchout?.trim() }
}

// Once an observation leaves the visible history, retain only its retry
// digests. Fingerprints expire independently of stable request IDs.
const RECEIPT_LIMIT = 256
const tail = values => Array.isArray(values) ? values.slice(-RECEIPT_LIMIT) : []
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const recent = (at, now) => Number.isSafeInteger(at) && at <= now && now - at < 300_000

function retryHistory(raw, evidence, now) {
  const saved = raw.reviewReceipts
  const ids = new Set(tail(saved?.ids).filter(digest))
  const fingerprints = new Map(tail(saved?.fingerprints).filter(pair =>
    Array.isArray(pair) && digest(pair[0]) && recent(pair[1], now)))
  return {
    has(event) {
      if (event.requestId && ids.has(canonicalHash(event.requestId))) return true
      if (fingerprints.has(event.dedupeKey)) return true
      return evidence.some(previous =>
        (event.requestId && previous.requestId === event.requestId) ||
        (previous.dedupeKey === event.dedupeKey && recent(Date.parse(previous.at), now)))
    },
    retain(previous) {
      if (previous.requestId) ids.add(canonicalHash(previous.requestId))
      const at = Date.parse(previous.at)
      if (digest(previous.dedupeKey) && recent(at, now)) fingerprints.set(previous.dedupeKey, at)
    },
    save(updated) {
      if (ids.size || fingerprints.size) {
        updated.reviewReceipts = { ids: tail([...ids]), fingerprints: tail([...fingerprints]) }
      } else delete updated.reviewReceipts
    },
  }
}

// Bind a pending observation to what is being learned. Changes to unrelated
// notes, profile, evidence or the resume anchor can still merge at commit.
function targetRevision(kp, course) {
  const criteria = kp.servesCriteria.map(id => [id, course.capstone?.criteria.find(c => c.id === id)?.text])
  return canonicalHash([
    course.goal, course.domain, kp.id, kp.title, kp.status === 'skipped',
    kp.sources, kp.prerequisites, criteria, criteria.length ? course.capstone?.task : null,
  ])
}

function changed() {
  return Object.assign(new Error('Review target changed. Read learn_map and learn_note again before recording.'), {
    status: 409, code: 'REVISION_CONFLICT',
  })
}

async function loadPoint(cwd, kpId) {
  const paths = store.paths(cwd)
  const course = normalizeCourse(await store.readJson(paths.course, null))
  const raw = await store.readJson(paths.kp(kpId), null)
  if (!raw || !course?.chapters.some(ch => ch.kpIds.includes(kpId))) {
    throw Object.assign(new Error('Unknown kpId. Check learn_map(read).'), { status: 404, code: 'NOT_FOUND' })
  }
  if (raw.id !== kpId) throw new Error('Mismatched knowledge point id')
  return { raw, kp: normalizeKp(raw), course }
}

function saved(kp) {
  return `学习记录 · 已保存「${kp.title.replace(/[\r\n]+/g, ' ')}」`
}

async function ignored(kp, env, now) {
  return {
    text: saved(kp) + '（重复请求已忽略）', idempotent: true,
    stats: await computeLearnStats(env.cwd, now, env),
  }
}

function appendEvidence(kp, event, now, activeDifficulty, history) {
  const at = now.toISOString()
  const prev = kp.capability
  const { level, independentSuccess, verified } = assessEvidence(prev, event, now)
  if (event.source !== 'self_report') {
    kp.capability = {
      peakLevel: Math.max(prev.peakLevel, level), lastLevel: level, lastKind: event.kind,
      lastAt: at, lastIndependentAt: independentSuccess ? at : prev.lastIndependentAt, verified,
      activeDifficulty: level >= 3 ? '' : prev.activeDifficulty,
    }
    if (verified && kp.status !== 'skipped') {
      kp.status = 'fluent'
      kp.statusSource = 'system'
    } else if (kp.status === 'unread') {
      kp.status = 'exploring'
      kp.statusSource = 'system'
    }
  }
  if (activeDifficulty !== undefined) kp.capability.activeDifficulty = activeDifficulty
  kp.evidence.push({ id: randomUUID(), at, ...event, level })
  if (kp.evidence.length > LIMITS.evidenceMaxEntries) {
    // Retain the sole record of the peak, plus the most recent observations.
    const peak = kp.evidence.findLastIndex(e => e.level === kp.capability.peakLevel)
    const [evicted] = kp.evidence.splice(peak === 0 ? 1 : 0, 1)
    history.retain(evicted)
  }
  return independentSuccess
}

function observations(kp, input, env, history, honesty) {
  const event = { ...input }
  if (event.source === 'self_report') return [event]
  if (honesty?.downgrade) {
    event.kind = 'guided'
    event.assistance = 'hint'
  }
  if (event.assistance !== 'none' && ['independent', 'transfer'].includes(event.kind)) event.kind = 'guided'
  if (event.assistance !== 'demo') return [event]

  // A demonstration earns no rating. A failed attempt *before* the demo is
  // a separate observation. Both are committed once under the original key.
  const demo = { ...event, kind: 'guided', recall: 'none' }
  if (event.recall !== 'forgot') return [demo]
  const failure = { kind: 'recall', source: event.source, assistance: 'none', recall: 'forgot', summary: event.summary }
  failure.dedupeKey = fingerprint(env.sessionId, { kpId: kp.id, ...failure })
  return history.has(failure) ? [demo] : [failure, demo]
}

async function commitRecord(input, env, snapshot, honesty) {
  const { cwd, signal } = env
  signal?.throwIfAborted()
  const now = env.now()
  const { kp, raw, course } = await loadPoint(cwd, input.kpId)
  const history = retryHistory(raw, kp.evidence, now.getTime())
  if (history.has(input.event)) return ignored(kp, env, now)
  // A first write may populate a previously absent legacy creation date.
  if ((snapshot.createdAt && snapshot.createdAt !== kp.createdAt) || snapshot.target !== targetRevision(kp, course)) throw changed()
  // A learner may have just chosen the same status as the system. Only a
  // review started after that choice may supersede their self-assessment.
  if (kp.statusSource === 'learner' && kp.status !== snapshot.learnerStatus) throw changed()
  if (snapshot.recentDialogue?.trim() && snapshot.intuition !== kp.notebook.intuition) {
    return { recheck: kp.notebook.intuition }
  }

  const paths = store.paths(cwd)
  const reviews = await store.readJson(paths.reviews, emptyReviews())
  // A skipped point is hidden from due lists but retains its scheduling history.
  const prior = kpFreshnessMap(reviews, course, [{ id: kp.id }], now).get(kp.id)?.card
  const firstCard = Object.keys(reviews.cards).length === 0
  let graded = false
  for (const event of observations(kp, input.event, env, history, honesty)) {
    const independent = appendEvidence(kp, event, now, input.activeDifficulty, history)
    const rating = reviewRating(event, independent, Boolean(prior))
    if (rating === null) continue
    grade(reviews, kp.id, rating, now, prior)
    graded = true
  }
  const { status, statusSource, capability, evidence } = kp
  const updated = mergeKpForWrite(raw, { status, statusSource, capability, evidence }, now.toISOString())
  history.save(updated)
  signal?.throwIfAborted()
  // Validate the latest profile before staging a card update.
  if (input.watchout) await patchLearnerProfile(cwd, { addWatchout: input.watchout }, now)
  if (graded) await store.writeJson(paths.reviews, reviews)
  await store.writeJson(paths.kp(kp.id), updated)
  const stats = await computeLearnStats(cwd, now, env)
  signal?.throwIfAborted()
  const text = saved(kp) + (honesty?.downgrade ? `\n${honesty.reason}，按有提示的表现记录。` : '')
  return { text, stats, ...(graded && firstCard ? { ensureReminder: true } : {}) }
}

async function record(args, env, decisions) {
  const { cwd, signal } = env
  const input = parseRecord(args, env)
  const { kind, source, assistance, summary, artifact, recall } = input.event
  const checkHonesty = decisions.config.enabled && decisions.service && source !== 'self_report'
    && assistance === 'none' && (kind === 'independent' || kind === 'transfer' || (kind === 'recall' && recall !== 'forgot'))
  const snapshot = await store.withWorkspaceRead(cwd, async () => {
    await store.validateStorePaths(cwd)
    const { raw, kp, course } = await loadPoint(cwd, input.kpId)
    const now = env.now()
    if (retryHistory(raw, kp.evidence, now.getTime()).has(input.event)) return ignored(kp, env, now)
    if (input.watchout) applyLearnerPatch(course.learner, { addWatchout: input.watchout })
    return {
      target: targetRevision(kp, course), createdAt: kp.createdAt, kpTitle: kp.title, intuition: kp.notebook.intuition,
      learnerStatus: kp.statusSource === 'learner' ? kp.status : null,
      recentDialogue: checkHonesty ? env.recentDialogue?.() : null,
    }
  })
  signal?.throwIfAborted()
  if (snapshot.idempotent) return snapshot
  // Only the intuition (not the entire notebook) is part of the provider
  // input. Refresh it at most once and always release the write queue first.
  for (let attempt = 0; attempt < 2; attempt++) {
    const honesty = checkHonesty ? await verifyHonesty({
      ...snapshot, kind, source, assistance, summary, artifact, signal, ...decisions,
    }) : null
    signal?.throwIfAborted()
    const result = await store.withWorkspaceWrite(cwd, () => commitRecord(input, env, snapshot, honesty))
    if (result.recheck === undefined) return result
    snapshot.intuition = result.recheck
  }
  throw changed()
}

/** Time since the previous attempt in the host's local calendar. */
export function timeAgo(then, now) {
  const minutes = Math.floor((now - then) / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const day = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  const days = (day(now) - day(then)) / 86_400_000
  if (days <= 0) return `${Math.floor(minutes / 60)} 小时前`
  if (days === 1) return `昨天 ${then.toTimeString().slice(0, 5)}`
  return `${days} 天前`
}

function describe(kp, now) {
  const parts = [`[${kp.id}] ${kp.title}`]
  const pitfall = kp.notebook.entries.findLast(entry => entry.kind === 'pitfall')
  if (Number.isFinite(Date.parse(kp.lastAt))) parts.push(`上次 ${timeAgo(new Date(kp.lastAt), now)}`)
  if (kp.notebook.intuition) parts.push(`直觉 ${kp.notebook.intuition.slice(0, 240)}`)
  if (pitfall) parts.push(`踩坑 ${pitfall.text.slice(0, 240)}`)
  if (kp.capability.activeDifficulty) parts.push(`当前难点 ${kp.capability.activeDifficulty}`)
  return parts.join(' · ')
}

async function due({ limit = 5 }, env, decisions) {
  check(Number.isInteger(limit) && limit >= 1 && limit <= 20, 'Expected limit between 1 and 20')
  const { cwd, signal } = env
  const now = env.now()
  const snapshot = await store.withWorkspaceRead(cwd, async () => {
    const paths = store.paths(cwd)
    const stats = await computeLearnStats(cwd, now, env)
    const course = normalizeCourse(await store.readJson(paths.course, null))
    const kps = (await store.listKps(cwd)).map(normalizeKp)
    const reviews = await store.readJson(paths.reviews, emptyReviews())
    return { course, kps, reviews, stats }
  })
  signal?.throwIfAborted()
  const group = await selectInterleaveGroup({ ...snapshot, now, limit, signal, ...decisions })
  signal?.throwIfAborted()
  const lines = [`保鲜回访 · ${group.dueCount} 项到期`]
  if (group.primary) {
    lines.push('优先回访 ' + describe(group.primary, now))
    for (const kp of group.interleavePartners) lines.push('交错搭档 ' + describe(kp, now))
    for (const kp of group.remaining) lines.push('其他到期 ' + describe(kp, now))
  } else {
    lines.push('暂无到期保鲜项。')
    for (const kp of group.fading) lines.push('即将到期 ' + describe(kp, now))
  }
  return { text: lines.join('\n'), stats: snapshot.stats }
}

export const learnReview = {
  name: 'learn_review',
  description: 'Get due review suggestions, record one observed learning event, or set the daily reminder on request. Record requires kpId, kind and summary. Distinguish assistance from recall. A first failed retrieval stays forgot even if hints helped later.',
  managesTransaction: true,
  parameters: {
    action: { type: 'string', required: true, enum: ['due', 'record', 'remind'] },
    limit: { type: 'integer', description: '1–20 items, default 5.' },
    kpId: { type: 'string' },
    kind: { type: 'string', enum: EVIDENCE_KINDS, description: 'Use transfer for independent work in a genuinely new situation.' },
    source: { type: 'string', enum: EVIDENCE_SOURCES, description: 'Observed artifact or action (learner_action), tutor-observed performance or recall/forgot event (tutor_observation, default — required to update review schedule), or unverified self-claim only (self_report, never updates capability or review schedule).' },
    assistance: { type: 'string', enum: ASSISTANCE_LEVELS, description: 'Use demo for a full worked solution and partial for a partial demonstration.' },
    recall: { type: 'string', enum: RECALL_GRADES, description: 'Use none for normal exploration. A recall event requires an actual retrieval rating.' },
    summary: { type: 'string', description: 'Who did what and what was observed, 1–400 characters.' },
    artifact: { type: 'string', description: 'A workspace-relative path, up to 240 characters.' },
    activeDifficulty: { type: 'string', description: 'A current obstacle, up to 240 characters. Empty string clears it.' },
    watchout: { type: 'string', description: 'A recurring pitfall, up to 200 characters.' },
    requestId: { type: 'string', description: 'Optional stable retry identifier, up to 120 letters, digits or _ . : -' },
    time: { type: 'string', description: 'Daily reminder time in HH:MM format.' },
  },
  async execute(args, env) {
    env.signal?.throwIfAborted()
    const config = getDecisionConfig()
    const service = config.enabled && env.decisionsActive !== false ? getGeminiDecisions() : null
    if (args.action === 'record') return record(args, env, { config, service })
    if (args.action === 'due') return due(args, env, { config, service })
    check(args.action === 'remind' && typeof args.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(args.time), 'Expected daily time HH:MM')
    const stats = await computeLearnStats(env.cwd, env.now(), env)
    env.signal?.throwIfAborted()
    // The compact Web receipt displays only the first line.
    if (!env.setReminder) return { text: '保鲜计划 · 尚未设置提醒，当前宿主未提供日程服务。', stats }
    await env.setReminder(args.time)
    return { text: `保鲜计划 · 每日 ${args.time} 提醒`, stats }
  },
}
