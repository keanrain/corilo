/** Shared learner documents. Reads project both generations without migrating
 * data. Writes run in the store's workspace transaction, including when called
 * inside a larger tool operation. Only user-editable fields enter revisions.
 */
import { createHash, randomUUID } from 'node:crypto'
import * as store from './store.js'
import { resolveSourceLabels, resolveSourceTargets, validateSources } from './ingest.js'

export const DOMAINS = ['conceptual', 'procedural', 'interpretive', 'craft', 'mixed']
export const KP_STATUSES = ['unread', 'exploring', 'fluent', 'skipped']
export const NOTE_KINDS = ['aha', 'pitfall', 'work']
export const EVIDENCE_KINDS = ['guided', 'independent', 'transfer', 'recall']
export const EVIDENCE_SOURCES = ['learner_action', 'tutor_observation', 'self_report']
export const ASSISTANCE_LEVELS = ['none', 'hint', 'partial', 'demo']
export const RECALL_GRADES = ['none', 'forgot', 'hard', 'good', 'easy']
export const CRITERION_STATUSES = ['open', 'met']
export const LIMITS = Object.freeze({
  chapters: 50, kps: 200, goal: 300, title: 120, capstoneTask: 300, criteria: 8,
  criterionText: 200, criterionNote: 400, intuition: 4000, noteEntries: 100, entryText: 1500,
  notebookMaxUtf8Bytes: 180_000, mapMaxUtf8Bytes: 180_000, evidenceMaxEntries: 30,
  profileText: 500, profileList: 30, profileItem: 200, resources: 50, resourceUrl: 2000,
  sourcesPerKp: 20, resumeArtifacts: 10, artifactPath: 240, activeDifficulty: 240,
  requestId: 120, resumeHeadline: 160, resumeDetail: 400,
})

const DAY = 86_400_000
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const array = (value) => Array.isArray(value) ? value : []
const strings = (value) => array(value).filter((s) => typeof s === 'string')
const string = (value) => typeof value === 'string' ? value : ''
const bounded = (value, limit) => string(value).slice(0, limit).toWellFormed()
const level = (value) => Number.isInteger(value) ? Math.max(0, Math.min(value, 4)) : 0
const error = (status, code, message, details) => Object.assign(new Error(message), { status, code, ...details })
const notFound = (what) => error(404, 'NOT_FOUND', what + ' not found')
const conflict = (latest) => error(409, 'REVISION_CONFLICT', 'Learning data changed. Review the latest version before saving.', { latest })

function check(valid, message) {
  if (!valid) throw error(400, 'INVALID_REQUEST', message)
}
function fields(value, allowed) {
  check(object(value) && Object.keys(value).every((key) => allowed.includes(key)), 'Invalid fields. Expected ' + allowed.join(', '))
}
function id(value) {
  try { return store.safeId(value) } catch { throw error(400, 'INVALID_REQUEST', 'Invalid id') }
}
function text(value, label, max, optional = false) {
  check(typeof value === 'string' && value.length <= max && (optional || value.trim()), 'Invalid ' + label + ' (max ' + max + ')')
  return value
}
function list(value, label, max, min = 0) {
  check(Array.isArray(value) && value.length >= min && value.length <= max, 'Invalid ' + label + ' (max ' + max + ')')
  return value
}
function byteLimit(value, maxBytes, code) {
  const actualBytes = Buffer.byteLength(JSON.stringify(value), 'utf8')
  if (actualBytes > maxBytes) throw error(413, code, 'Exceeds ' + maxBytes + ' UTF-8 bytes', { maxBytes, actualBytes })
}

// Avoid accepting a malformed timestamp as a distant past independent event.
// Date.parse alone accepts e.g. "0" and rolls February 30 into March.
function iso(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return null
  const day = value.slice(0, 10)
  return Number.isFinite(Date.parse(value)) && new Date(day).toISOString().startsWith(day) ? value : null
}

function safeArtifact(path) {
  return typeof path === 'string' && path.length <= LIMITS.artifactPath && !/[\\:\p{Cc}]/u.test(path) &&
    path.split('/').every((part) => part && part === part.trim() && !part.startsWith('.') && !part.startsWith('~'))
}

/** Display-only relative paths. No artifact is opened or executed here. */
export function validateArtifactPath(path) {
  check(safeArtifact(path), 'Invalid relative artifact path')
  return path
}

function normalizeResume(raw) {
  if (!object(raw) || !string(raw.kpId)) return null
  try { store.safeId(raw.kpId) } catch { return null }
  return {
    kpId: raw.kpId, headline: bounded(raw.headline, LIMITS.resumeHeadline),
    lastAccomplished: bounded(raw.lastAccomplished, LIMITS.resumeDetail),
    nextStep: bounded(raw.nextStep, LIMITS.resumeDetail), openQuestion: bounded(raw.openQuestion, LIMITS.resumeDetail),
    artifacts: array(raw.artifacts).filter(safeArtifact).slice(0, LIMITS.resumeArtifacts), updatedAt: string(raw.updatedAt),
  }
}

function normalizeCapstone(raw) {
  // An explicit v2 null means cleared, even if the old task remains on disk.
  const legacy = raw.version !== 2 && !Object.hasOwn(raw, 'capstone')
  const task = legacy ? raw.capstoneTask : raw.capstone?.task
  if (!string(task)) return null
  const criteria = array(legacy ? raw.acceptanceCriteria : raw.capstone.criteria).map((c, i) => ({
    id: string(c?.id) || 'c' + (i + 1), text: string(c?.text ?? c), status: c?.status === 'met' ? 'met' : 'open',
    note: string(c?.note), updatedAt: string(c?.updatedAt ?? raw.updatedAt ?? raw.createdAt),
  }))
  return { task, criteria }
}

export function normalizeCourse(raw) {
  if (!object(raw)) return null
  const learner = raw.learner ?? {}
  const style = learner.preferOrder === 'example-first' ? '偏好先看具体范例再归纳'
    : learner.preferOrder === 'rule-first' ? '偏好先抓核心规则再做验证' : ''
  return {
    version: 2, goal: string(raw.goal), domain: DOMAINS.includes(raw.domain) ? raw.domain : 'mixed',
    capstone: normalizeCapstone(raw), resume: normalizeResume(raw.resume),
    learner: {
      background: string(learner.background), style: string(learner.style ?? style),
      strengths: strings(learner.strengths ?? learner.knownConcepts), watchouts: strings(learner.watchouts),
    },
    chapters: array(raw.chapters).map((c, i) => ({ id: string(c?.id) || 'ch' + (i + 1), title: string(c?.title), kpIds: strings(c?.kpIds) })),
    resources: array(raw.resources).map((r) => ({ title: string(r?.title), url: string(r?.url), note: string(r?.note) })),
    createdAt: string(raw.createdAt), updatedAt: string(raw.updatedAt),
  }
}

export function mergeCourseForWrite(raw, next, nowIso) {
  const legacy = raw?.version === 2 ? null : normalizeCourse(raw)
  let capstone = next.capstone
  if (capstone === undefined) {
    capstone = legacy?.capstone ?? raw?.capstone ?? null
    // Materialize missing fallback dates before updating the course clock.
    // Otherwise a profile change could also change a criterion's revision.
    if (string(capstone?.task) && array(capstone.criteria).some((c) => c?.updatedAt == null)) {
      const criteria = normalizeCapstone(raw).criteria.map((row, i) => {
        const old = capstone.criteria[i]
        return object(old) ? { ...old, updatedAt: row.updatedAt } : row
      })
      capstone = { ...capstone, criteria }
    }
  }
  return {
    ...raw, ...next, version: 2, domain: next.domain ?? legacy?.domain ?? raw?.domain ?? 'mixed',
    chapters: next.chapters ?? raw?.chapters ?? [], resources: next.resources ?? raw?.resources ?? [],
    learner: { ...raw?.learner, ...legacy?.learner, ...next.learner },
    resume: next.resume === undefined ? raw?.resume ?? null : next.resume,
    capstone, createdAt: raw?.createdAt ?? next.createdAt ?? nowIso, updatedAt: nowIso,
  }
}

function statusOf(raw) {
  if (raw.skipped === true || raw.status === 'skipped') return 'skipped'
  if (KP_STATUSES.includes(raw.status)) return raw.status
  if (['proficient', 'expert'].includes(raw.mastery)) return 'fluent'
  if ((raw.phase && raw.phase !== 'describe') || array(raw.models).some((m) =>
    m?.phase !== 'describe' || m?.targetMap?.statement || m?.targetMap?.examples?.length)) return 'exploring'
  return 'unread'
}

function capabilityOf(raw) {
  const c = raw.capability
  if (object(c)) {
    const lastLevel = level(c.lastLevel)
    return {
      peakLevel: Math.max(level(c.peakLevel), lastLevel), lastLevel, verified: c.verified === true,
      lastKind: EVIDENCE_KINDS.includes(c.lastKind) ? c.lastKind : null, lastAt: iso(c.lastAt),
      lastIndependentAt: iso(c.lastIndependentAt), activeDifficulty: bounded(c.activeDifficulty, LIMITS.activeDifficulty),
    }
  }
  const hasLevel = Number.isInteger(raw.independence)
  const peakLevel = hasLevel ? level(raw.independence)
    : raw.mastery === 'expert' ? 4 : raw.mastery === 'proficient' ? 3 : raw.mastery === 'novice' ? 2 : 0
  return {
    peakLevel, lastLevel: peakLevel, verified: peakLevel >= 3, lastKind: null, lastAt: null,
    lastIndependentAt: hasLevel ? iso(raw.lastIndependentAt) : null, activeDifficulty: '',
  }
}

function evidenceOf(e) {
  const kind = EVIDENCE_KINDS.includes(e.kind) ? e.kind : 'guided'
  const source = EVIDENCE_SOURCES.includes(e.source) ? e.source : 'tutor_observation'
  const assistance = ASSISTANCE_LEVELS.includes(e.assistance) ? e.assistance : kind === 'guided' ? 'hint' : 'none'
  return {
    id: string(e.id), at: string(e.at), kind, source, assistance, summary: string(e.summary),
    level: source === 'self_report' || assistance === 'demo' ? 0 : level(e.level),
    recall: RECALL_GRADES.includes(e.recall) ? e.recall : 'none', dedupeKey: string(e.dedupeKey),
    ...(safeArtifact(e.artifact) ? { artifact: e.artifact } : {}), ...(string(e.requestId) ? { requestId: e.requestId } : {}),
  }
}

function archiveOf(raw) {
  const models = array(raw.models).filter(object).map((m) => {
    const target = m.targetMap ?? {}
    return {
      id: string(m.id), heading: m.heading || m.concept || [m.input, m.output].filter(Boolean).join(' → ') || string(m.id),
      statement: string(target.statement?.text ?? target.statement), annotation: string(target.annotation),
      history: structuredClone(array(target.statement?.history)), examples: structuredClone(array(target.examples)),
    }
  })
  const facts = array(raw.facts).filter(object).map((f) => ({ id: string(f.id), prompt: string(f.prompt), answer: string(f.answer) }))
  return models.length || facts.length ? { models, facts } : null
}

// Route reads and writes must not copy notebook text and archive histories
// for every point merely to compute progress or change one title.
function routePoint(raw) {
  return {
    id: string(raw.id), title: string(raw.title), status: statusOf(raw),
    statusSource: raw.statusSource === 'learner' && (raw.skipped === true || KP_STATUSES.includes(raw.status)) ? 'learner' : 'system',
    prerequisites: strings(raw.prerequisites), servesCriteria: strings(raw.servesCriteria), sources: strings(raw.sources),
    capability: capabilityOf(raw),
  }
}

export function normalizeKp(raw) {
  const notebook = raw.notebook ?? {}
  return {
    ...routePoint(raw), evidence: array(raw.evidence).filter(object).slice(-LIMITS.evidenceMaxEntries).map(evidenceOf),
    notebook: {
      intuition: bounded(notebook.intuition, LIMITS.intuition),
      entries: array(notebook.entries).filter(object).slice(0, LIMITS.noteEntries).map((e, i) => ({
        id: string(e.id) || 'n' + (i + 1), kind: NOTE_KINDS.includes(e.kind) ? e.kind : 'aha',
        text: bounded(e.text, LIMITS.entryText), at: string(e.at), ...(string(e.source) ? { source: e.source } : {}),
      })),
    },
    legacyArchive: archiveOf(raw), createdAt: string(raw.createdAt), updatedAt: string(raw.updatedAt),
  }
}

export function mergeKpForWrite(raw, next, nowIso) {
  const result = { ...raw }
  const defaults = { ...routePoint(raw ?? next), notebook: { intuition: '', entries: [] }, evidence: [] }
  // Explicit allowlist keeps legacy fields intact, even on a partial save.
  for (const key of ['id', 'title', 'status', 'statusSource', 'prerequisites', 'servesCriteria', 'sources', 'capability', 'evidence', 'notebook']) {
    if (next[key] !== undefined) result[key] = next[key]
    else if (result[key] === undefined) result[key] = defaults[key]
  }
  delete result.legacyArchive
  result.skipped = (next.status ?? defaults.status) === 'skipped'
  result.createdAt = raw?.createdAt ?? (next.createdAt || nowIso)
  result.updatedAt = nowIso
  return result
}

/** Classify a single observation. Peak ability and scheduling are separate
 * decisions. A return graded for recall must qualify as a spaced return even
 * when the exercise also involved transfer.
 */
export function assessEvidence(prev, { kind, source = 'tutor_observation', assistance = kind === 'guided' ? 'hint' : 'none', recall = 'none' }, now = new Date()) {
  check(EVIDENCE_KINDS.includes(kind) && EVIDENCE_SOURCES.includes(source) &&
    ASSISTANCE_LEVELS.includes(assistance) && RECALL_GRADES.includes(recall), 'Invalid evidence')
  check(kind !== 'recall' || recall !== 'none', 'Recall requires a recall grade')
  const verified = prev.verified === true
  if (source === 'self_report' || assistance === 'demo') return { level: 0, independentSuccess: false, verified }
  if (assistance !== 'none' || kind === 'guided' || recall === 'forgot') return { level: 1, independentSuccess: false, verified }

  const last = iso(prev.lastAt), independent = iso(prev.lastIndependentAt)
  const assisted = prev.lastLevel <= 1 && last && now.getTime() - Date.parse(last) < DAY
  const spaced = independent !== null && now.getTime() - Date.parse(independent) >= DAY && !assisted
  let eventLevel = 2
  if (kind === 'transfer' && (recall === 'none' || spaced)) eventLevel = spaced ? 4 : 3
  else if (spaced) eventLevel = kind === 'recall' && prev.peakLevel >= 3 && recall !== 'hard' ? 4 : 3
  return { level: eventLevel, independentSuccess: true, verified: verified || spaced || (kind === 'transfer' && recall === 'none') }
}

/** Validate the complete prospective graph before changing any documents. */
export function validateChaptersDag(chapters) {
  const chapterIds = new Set(), kpSpecs = new Map()
  for (const [index, chapter] of list(chapters, 'chapters', LIMITS.chapters, 1).entries()) {
    check(object(chapter), 'Invalid chapter')
    const chapterId = chapter.id === undefined ? 'ch' + (index + 1) : id(chapter.id)
    check(!chapterIds.has(chapterId), 'Duplicate chapter id')
    chapterIds.add(chapterId)
    for (const spec of list(chapter.kps, 'knowledge points', LIMITS.kps, 1)) {
      const key = id(spec?.id)
      check(kpSpecs.size < LIMITS.kps, 'Too many knowledge points')
      check(!kpSpecs.has(key), 'Duplicate knowledge point id')
      kpSpecs.set(key, spec)
    }
  }
  const visiting = new Set(), done = new Set()
  function visit(key) {
    if (done.has(key)) return
    check(!visiting.has(key), 'Cyclic prerequisites')
    const kp = kpSpecs.get(key)
    check(kp, 'Unknown prerequisite ' + key)
    visiting.add(key)
    if (kp.prerequisites !== undefined) {
      for (const dep of list(kp.prerequisites, 'prerequisites', LIMITS.kps)) visit(id(dep))
    }
    visiting.delete(key)
    done.add(key)
  }
  for (const key of kpSpecs.keys()) visit(key)
  return { kpSpecs, kpIds: new Set(kpSpecs.keys()) }
}

const route = (course) => new Set(array(course?.chapters).flatMap((c) => array(c?.kpIds)))

export function currentKp(course, kps) {
  const ids = route(course), byId = new Map(array(kps).filter(object).map((kp) => [kp.id, kp])), seen = new Set()
  function visit(key) {
    const kp = byId.get(key)
    if (!kp || !ids.has(key) || seen.has(key) || kp.status === 'fluent' || kp.status === 'skipped') return null
    seen.add(key)
    for (const dep of array(kp.prerequisites)) {
      const candidate = visit(dep)
      if (candidate) return candidate
    }
    return kp
  }
  for (const key of ids) {
    const candidate = visit(key)
    if (candidate) return candidate
  }
  return null
}

export function canonicalHash(value) {
  const json = JSON.stringify(value, (_, v) => object(v) ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]])) : v)
  return createHash('sha256').update(json ?? 'null').digest('hex')
}

function editableKp({ id, title, status, statusSource, prerequisites, servesCriteria, sources }) {
  return { id, title, status, statusSource, prerequisites, servesCriteria, sources }
}

// The size check and revision share one projection. A resume or profile update
// can never invalidate a map draft. Orphaned KPs remain accessible by ID.
function editableMap({ goal, domain, capstone, chapters, resources }, kps) {
  return {
    goal, domain, capstone, chapters, resources,
    kps: kps.map(editableKp).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  }
}

export function mapRevision(rawCourse, rawKps) {
  const course = normalizeCourse(rawCourse)
  if (!course) return canonicalHash(null)
  const ids = route(course)
  return canonicalHash(editableMap(course, rawKps.filter((kp) => ids.has(kp.id)).map(routePoint)))
}

function notebookHash(kpId, title, notebook) {
  return canonicalHash({ kpId, title, notebook })
}

export function noteRevision(rawKp) {
  const { id, title, notebook } = normalizeKp(rawKp)
  return notebookHash(id, title, notebook)
}

/** Prefer a single KP card over every historical model card. Otherwise pick
 * the earliest due legacy card, independent of object insertion order.
 */
export function kpFreshnessMap(reviews, course, kps, now = new Date()) {
  const ids = route(course), result = new Map()
  const active = new Set(kps.filter((kp) => ids.has(kp.id) && kp.status !== 'skipped' && !kp.skipped).map((kp) => kp.id))
  const cards = reviews?.cards ?? {}
  for (const [key, entry] of Object.entries(cards)) {
    const [kpId, modelId] = key.split('/')
    if (!active.has(kpId) || (modelId && Object.hasOwn(cards, kpId))) continue
    const card = entry?.card
    const due = card?.due instanceof Date ? card.due.getTime() : Date.parse(iso(card?.due) ?? '')
    if (!Number.isFinite(due) || (result.has(kpId) && Date.parse(result.get(kpId).dueAt) <= due)) continue
    const freshness = due <= now.getTime() ? 'due' : due <= now.getTime() + 3 * DAY ? 'fading' : 'fresh'
    result.set(kpId, { freshness, dueAt: new Date(due).toISOString(), card })
  }
  return result
}

async function loadMap(cwd) {
  await store.validateStorePaths(cwd)
  const paths = store.paths(cwd)
  const raw = await store.readJson(paths.course, null)
  const rawKps = new Map((await store.listKps(cwd)).map((kp) => [kp.id, kp]))
  const reviews = await store.readJson(paths.reviews, { cards: {} })
  return { raw, course: normalizeCourse(raw), rawKps, reviews }
}

// Only read-only operations may use this projection. Edits, exports and
// restores still need the entire original record, including detached points.
async function loadProgress(cwd) {
  const documents = await store.readProgressDocuments(cwd)
  const rawKps = new Map()
  for (const [key, kp] of Object.entries(documents)) if (key.startsWith('kp/')) rawKps.set(kp.id, kp)
  return { course: normalizeCourse(documents.course), rawKps, reviews: documents.reviews ?? { cards: {} } }
}

// A route edit can hide a bookmark but only an explicit resume edit clears it.
function visibleResume(resume, kps) {
  return resume && kps.some((kp) => kp.id === resume.kpId && kp.status !== 'skipped') ? resume : null
}

export function kpNeedsRefresh(kp) {
  return Boolean(
    kp?.capability?.verified === true &&
    kp.capability.lastKind === 'recall' &&
    typeof kp.capability.lastLevel === 'number' &&
    kp.capability.lastLevel <= 1
  )
}

function computeCurrentStage(course, kps, current, resume) {
  const chapters = Array.isArray(course?.chapters) ? course.chapters : []
  if (!chapters.length) return null
  const byId = new Map(kps.map((kp) => [kp.id, kp]))
  const targetId = current?.id ?? resume?.kpId
  let idx = targetId ? chapters.findIndex((ch) => ch.kpIds.includes(targetId)) : -1
  if (idx === -1) {
    idx = chapters.findIndex((ch) => ch.kpIds.some((id) => {
      const kp = byId.get(id)
      return kp && kp.status !== 'skipped'
    }))
  }
  if (idx === -1) return null
  const ch = chapters[idx]
  const activeKps = ch.kpIds.map((id) => byId.get(id)).filter((kp) => kp && kp.status !== 'skipped')
  if (!activeKps.length) return null
  return {
    id: ch.id,
    title: ch.title,
    index: idx + 1,
    totalChapters: chapters.length,
    explored: activeKps.filter((kp) => kp.status !== 'unread').length,
    mastered: activeKps.filter((kp) => kp.capability.verified).length,
    total: activeKps.length,
  }
}

function summarize({ course, rawKps, reviews }, now, { decisionsActive } = {}) {
  const kps = [...route(course)].filter((key) => rawKps.has(key)).map((key) => routePoint(rawKps.get(key)))
  const active = kps.filter((kp) => kp.status !== 'skipped')
  const freshness = kpFreshnessMap(reviews, course, active, now)
  const current = currentKp(course, kps)
  const resume = visibleResume(course.resume, kps)
  const total = active.length
  const explored = active.filter((kp) => kp.status !== 'unread').length
  const mastered = active.filter((kp) => kp.capability.verified).length
  const needsRefresh = active.filter((kp) => kpNeedsRefresh(kp)).length
  const fluent = active.filter((kp) => kp.status === 'fluent')
  const cards = [...freshness.values()]
  const stats = {
    goal: course.goal, domain: course.domain,
    current: current && { id: current.id, title: current.title, status: current.status },
    due: cards.filter((c) => c.freshness === 'due').length, fading: cards.filter((c) => c.freshness === 'fading').length,
    total, skipped: kps.length - total, explored, mastered, needsRefresh, fluent: fluent.length,
    selfMarkedFluent: fluent.filter((kp) => kp.statusSource === 'learner' && !kp.capability.verified).length,
    percent: total ? Math.round(mastered / total * 100) : 0,
    resume, decisionsActive: Boolean(decisionsActive),
    stage: computeCurrentStage(course, kps, current, resume),
  }
  return { kps, freshness, stats }
}

export async function computeLearnStats(cwd, now = new Date(), options) {
  const state = await loadProgress(cwd)
  return state.course ? summarize(state, now, options).stats : null
}

function mapSnapshot(state, now, options) {
  const { course } = state
  if (!course) return null
  const { kps, freshness, stats } = summarize(state, now, options)
  const byId = new Map(kps.map((kp) => [kp.id, kp]))
  const chapters = course.chapters.map(({ id, title, kpIds }) => ({
    id, title,
    kps: kpIds.filter((key) => byId.has(key)).map((key) => {
      const kp = byId.get(key), card = freshness.get(key)
      return {
        ...editableKp(kp), verified: kp.capability.verified, needsRefresh: kpNeedsRefresh(kp), activeDifficulty: kp.capability.activeDifficulty,
        freshness: card?.freshness ?? null, dueAt: card?.dueAt ?? null,
      }
    }),
  }))
  const { goal, domain, learner, capstone, resources } = course
  return { revision: canonicalHash(editableMap(course, kps)), view: { goal, domain, learner, resume: stats.resume, capstone, chapters, resources, stats } }
}

function collectKpSources(kp) {
  const refs = [...kp.sources]
  for (const entry of kp.notebook?.entries ?? kp.entries ?? []) if (entry.source) refs.push(entry.source)
  for (const model of kp.legacyArchive?.models ?? []) {
    for (const example of model.examples ?? []) {
      if (typeof example?.source === 'string' && example.source) refs.push(example.source)
      for (const s of strings(example?.sources)) refs.push(s)
    }
  }
  return refs
}

function labelsFromTargets(sourceTargets) {
  const labels = {}
  for (const [ref, target] of Object.entries(sourceTargets)) {
    if (target?.label) labels[ref] = target.label
  }
  return labels
}

async function withMapSourceLabels(cwd, snapshot) {
  if (!snapshot) return null
  const refs = []
  for (const r of snapshot.view.resources) if (r.url) refs.push(r.url)
  for (const ch of snapshot.view.chapters) for (const kp of ch.kps) refs.push(...kp.sources)
  const sourceTargets = await resolveSourceTargets(cwd, refs)
  return { ...snapshot, view: { ...snapshot.view, sourceLabels: labelsFromTargets(sourceTargets), sourceTargets } }
}

async function withNoteSourceLabels(cwd, snapshot) {
  const refs = collectKpSources(snapshot.view)
  const sourceTargets = await resolveSourceTargets(cwd, refs)
  return { ...snapshot, view: { ...snapshot.view, sourceLabels: labelsFromTargets(sourceTargets), sourceTargets } }
}

export async function readMapSnapshot(cwd, now = new Date(), options) {
  const snapshot = mapSnapshot(await loadProgress(cwd), now, options)
  if (options?.includeSources === false) return snapshot
  return withMapSourceLabels(cwd, snapshot)
}

function editCapstone(value, previous, nowIso) {
  if (value === null) return null
  fields(value, ['task', 'criteria'])
  const task = text(value.task, 'capstone task', LIMITS.capstoneTask).trim()
  // String-only tool calls cannot carry the IDs generated by the Web editor.
  // Match by text across reordering. Never reassign a removed criterion's ID
  // to a new one implicitly, or an unchanged KP link could silently move.
  const rows = list(value.criteria, 'criteria', LIMITS.criteria, 1)
  const prior = new Map(previous?.criteria.map(c => [c.id, c]))
  const reserved = new Set([...prior.keys(), ...rows.map(row => row?.id)])
  let sequence = 1
  function newId() {
    while (reserved.has('c' + sequence)) sequence++
    return 'c' + sequence++
  }
  const ids = new Set(), labels = new Set()
  const criteria = rows.map((item) => {
    const row = typeof item === 'string' ? { text: item } : item
    fields(row, ['id', 'text', 'status', 'note', 'updatedAt'])
    const label = text(row.text, 'criterion text', LIMITS.criterionText).trim()
    const key = row.id === undefined
      ? previous?.criteria.find(c => c.text.trim() === label)?.id ?? newId()
      : id(row.id)
    check(!ids.has(key) && !labels.has(label), 'Duplicate criterion')
    ids.add(key)
    labels.add(label)
    const old = prior.get(key)
    const status = row.status === undefined ? old?.status ?? 'open' : row.status
    check(CRITERION_STATUSES.includes(status), 'Invalid criterion status')
    const note = row.note === undefined ? old?.note ?? '' : text(row.note, 'criterion note', LIMITS.criterionNote, true)
    // A full editor snapshot may echo the original proof alongside a new task.
    if (old && (old.text.trim() !== label || previous.task.trim() !== task)) {
      return { id: key, text: label, status: 'open', note: '', updatedAt: nowIso }
    }
    const updatedAt = old?.status === status && old.note === note ? old.updatedAt : nowIso
    return { id: key, text: label, status, note, updatedAt }
  })
  return { task, criteria }
}

function reference(value) {
  return text(value, 'source', LIMITS.resourceUrl).trim()
}

async function checkReferences(cwd, refs) {
  if (!refs.size) return
  try { await validateSources(cwd, [...refs]) } catch {
    throw error(400, 'INVALID_REQUEST', 'Invalid source. Use an existing material block or an HTTP(S) URL.')
  }
}

function editResources(value, refs) {
  return list(value, 'resources', LIMITS.resources).map((r) => {
    fields(r, ['title', 'url', 'note'])
    const url = reference(r.url)
    refs.add(url)
    check(r.note === undefined || typeof r.note === 'string', 'Invalid resource note')
    return { title: text(r.title, 'resource title', LIMITS.title).trim(), url, note: r.note ?? '' }
  })
}

function editChapters(chapters, state, changed, refs, statusSource, expected) {
  const active = route(state.course)
  // Optional fields on a reused ID keep their prior values. Validate the DAG
  // after that merge so dropping a prerequisite cannot create a dangling edge.
  const draft = list(chapters, 'chapters', LIMITS.chapters, 1).map((c, index) => {
    fields(c, ['id', 'title', 'kps'])
    const title = text(c.title, 'chapter title', LIMITS.title).trim()
    const kps = list(c.kps, 'knowledge points', LIMITS.kps, 1).map((spec) => {
      fields(spec, ['id', 'title', 'renameFrom', 'restore', 'status', 'prerequisites', 'servesCriteria', 'sources'])
      const key = id(spec.id)
      check(!changed.has(key), 'Duplicate knowledge point id')
      check(changed.size < LIMITS.kps, 'Too many knowledge points')
      const raw = state.rawKps.get(key)
      const kp = routePoint(raw ?? { id: key })
      const label = text(spec.title, 'knowledge point title', LIMITS.title).trim()
      if (spec.renameFrom !== undefined) {
        check(raw && text(spec.renameFrom, 'previous title', LIMITS.title).trim() === kp.title.trim(),
          'Previous title does not match. Read the map again.')
      }
      // Revisions cover only active IDs. Even a matching title like "Intro"
      // can be an accidental collision with another course's detached point.
      const detached = raw && !active.has(key)
      check(spec.restore === undefined || typeof spec.restore === 'boolean', 'Invalid restore flag')
      check(!spec.restore || detached, 'Only detached points can be restored.')
      if (detached) {
        check(label === kp.title.trim() && (statusSource !== 'system' || spec.restore === true),
          'This ID belongs to a detached point. Supply its original title and restore: true to recover it, or use a new ID.')
      } else if (raw && label !== kp.title.trim()) {
        check((statusSource === 'learner' && expected !== undefined) || spec.renameFrom !== undefined,
          'To rename the same point, provide its previous title in renameFrom. Use a new ID for a different point.')
      }
      kp.title = label
      if (spec.status !== undefined && spec.status !== kp.status) {
        check(KP_STATUSES.includes(spec.status), 'Invalid status')
        kp.status = spec.status
        kp.statusSource = statusSource
      }
      if (spec.prerequisites !== undefined) kp.prerequisites = [...new Set(list(spec.prerequisites, 'prerequisites', LIMITS.kps).map(id))]
      if (spec.servesCriteria !== undefined) kp.servesCriteria = [...new Set(list(spec.servesCriteria, 'servesCriteria', LIMITS.criteria).map(id))]
      if (spec.sources !== undefined) {
        kp.sources = [...new Set(list(spec.sources, 'sources', LIMITS.sourcesPerKp).map(reference))]
        const previous = new Set(strings(raw?.sources))
        for (const ref of kp.sources) if (!previous.has(ref)) refs.add(ref)
      }
      changed.set(key, kp)
      return kp
    })
    return { id: c.id === undefined ? 'ch' + (index + 1) : id(c.id), title, kps }
  })
  validateChaptersDag(draft)
  return draft.map(({ id, title, kps }) => ({ id, title, kpIds: kps.map((kp) => kp.id) }))
}

async function writeSnapshot(cwd, operation, latest) {
  try {
    return await store.withWorkspaceWrite(cwd, operation)
  } catch (cause) {
    // Another process may have won the store's final SQLite revision check.
    // Never replay an edit. Reopen a fresh snapshot for the conflict receipt.
    if (cause.code === 'LEARN_CONFLICT') throw conflict(await latest())
    throw cause
  }
}

export function saveMapSnapshot(cwd, args, now = new Date(), options = {}) {
  return writeSnapshot(cwd, async () => {
    fields(args, ['expected', 'patch'])
    const { patch, expected } = args
    fields(patch, ['kpStatus', 'goal', 'domain', 'capstone', 'chapters', 'resources'])
    check(Object.keys(patch).length > 0, 'Empty map edit')
    const state = await loadMap(cwd)
    if (expected !== undefined) {
      check(typeof expected === 'string', 'Invalid expected revision')
      const latest = mapSnapshot(state, now, options)
      if (!latest) throw notFound('Course')
      if (expected !== latest.revision) throw conflict(await withMapSourceLabels(cwd, latest))
    }

    const stamp = now.toISOString(), refs = new Set(), changed = new Map()
    const statusSource = options.statusSource === 'system' ? 'system' : 'learner'
    const course = state.course ?? normalizeCourse({ createdAt: stamp })
    if (!state.raw || patch.goal !== undefined) course.goal = text(patch.goal, 'goal', LIMITS.goal).trim()
    if (patch.domain !== undefined) {
      check(DOMAINS.includes(patch.domain), 'Invalid domain')
      course.domain = patch.domain
    }
    if (patch.capstone !== undefined) course.capstone = editCapstone(patch.capstone, course.capstone, stamp)
    if (patch.resources !== undefined) course.resources = editResources(patch.resources, refs)
    if (!state.raw || patch.chapters !== undefined) {
      course.chapters = editChapters(patch.chapters, state, changed, refs, statusSource, expected)
    }

    const ids = route(course)
    if (patch.kpStatus !== undefined) {
      fields(patch.kpStatus, ['id', 'status'])
      const key = id(patch.kpStatus.id)
      check(ids.has(key) && (changed.has(key) || state.rawKps.has(key)), 'Unknown knowledge point')
      check(KP_STATUSES.includes(patch.kpStatus.status), 'Invalid status')
      const kp = changed.get(key) ?? routePoint(state.rawKps.get(key))
      changed.set(key, { ...kp, status: patch.kpStatus.status, statusSource })
    }

    const kps = [...ids].map((key) => {
      if (changed.has(key)) return changed.get(key)
      check(state.rawKps.has(key), 'Missing knowledge point')
      return routePoint(state.rawKps.get(key))
    })
    const criteria = new Set(course.capstone?.criteria.map((c) => c.id))
    for (const kp of kps) check(kp.servesCriteria.every((key) => criteria.has(key)), 'Unknown capstone criterion')
    byteLimit(editableMap(course, kps), LIMITS.mapMaxUtf8Bytes, 'MAP_LIMIT_EXCEEDED')
    await checkReferences(cwd, refs)

    // Retain detached records for later reuse with the same ID.
    const paths = store.paths(cwd)
    for (const [key, kp] of changed) {
      const raw = state.rawKps.get(key)
      const value = mergeKpForWrite(raw, raw ? editableKp(kp) : kp, stamp)
      await store.writeJson(paths.kp(key), value)
      state.rawKps.set(key, value)
    }
    // A partial map edit must leave every unrelated stored field intact.
    const edits = state.raw ? {} : course
    for (const key of ['goal', 'domain', 'capstone', 'chapters', 'resources']) {
      if (patch[key] !== undefined) edits[key] = course[key]
    }
    const next = mergeCourseForWrite(state.raw, edits, stamp)
    await store.writeJson(paths.course, next)
    state.course = normalizeCourse(next)
    const snapshot = await withMapSourceLabels(cwd, mapSnapshot(state, now, options))
    return { ...snapshot, stats: snapshot.view.stats }
  }, () => readMapSnapshot(cwd, now, options))
}

// Validate dependent edits before staging the combined update.
export function buildResume(value, { kps, stats, resume }, stamp) {
  if (value === null) return null
  fields(value, ['kpId', 'headline', 'lastAccomplished', 'nextStep', 'openQuestion', 'artifacts', 'updatedAt'])
  if (value.kpId === null) return null
  const kpId = id(value.kpId ?? resume?.kpId ?? stats.current?.id)
  check(kps.some((kp) => kp.id === kpId), 'Unknown resume knowledge point')
  const old = resume?.kpId === kpId ? resume : null
  const next = { kpId, updatedAt: stamp }
  for (const key of ['headline', 'lastAccomplished', 'nextStep', 'openQuestion']) {
    const max = key === 'headline' ? LIMITS.resumeHeadline : LIMITS.resumeDetail
    next[key] = value[key] === undefined ? old?.[key] ?? '' : text(value[key], key, max, true)
  }
  next.artifacts = value.artifacts === undefined ? [...(old?.artifacts ?? [])]
    : list(value.artifacts, 'artifacts', LIMITS.resumeArtifacts).map(validateArtifactPath)
  return next
}

export function saveResumeSnapshot(cwd, value, now = new Date(), options) {
  return store.withWorkspaceWrite(cwd, async () => {
    const state = await loadMap(cwd)
    if (!state.course) throw notFound('Course')
    const stamp = now.toISOString()
    const { kps, stats } = summarize(state, now, options)
    const anchor = buildResume(value, { kps, stats, resume: stats.resume }, stamp)
    await store.writeJson(store.paths(cwd).course, mergeCourseForWrite(state.raw, { resume: anchor }, stamp))
    const resume = visibleResume(anchor, kps)
    return { resume, stats: { ...stats, resume } }
  })
}

export function applyLearnerPatch(current, patch) {
  fields(patch, ['background', 'style', 'strengths', 'watchouts', 'addStrength', 'addWatchout', 'removeWatchout'])
  const profile = {
    background: current?.background ?? '', style: current?.style ?? '',
    strengths: [...(current?.strengths ?? [])], watchouts: [...(current?.watchouts ?? [])],
  }
  const item = (v) => text(v, 'profile item', LIMITS.profileItem).trim()
  for (const key of ['background', 'style']) {
    if (patch[key] !== undefined) profile[key] = text(patch[key], key, LIMITS.profileText, true)
  }
  for (const [key, add] of [['strengths', 'addStrength'], ['watchouts', 'addWatchout']]) {
    if (patch[key] !== undefined) profile[key] = [...new Set(list(patch[key], key, LIMITS.profileList).map(item))]
    if (key === 'watchouts' && patch.removeWatchout !== undefined) {
      const remove = item(patch.removeWatchout)
      profile[key] = profile[key].filter((v) => v !== remove)
    }
    if (patch[add] !== undefined) {
      const entry = item(patch[add])
      if (!profile[key].includes(entry)) profile[key].push(entry)
      check(profile[key].length <= LIMITS.profileList, 'Too many ' + key)
    }
  }
  return profile
}

export function patchLearnerProfile(cwd, patch, now = new Date()) {
  return store.withWorkspaceWrite(cwd, async () => {
    await store.validateStorePaths(cwd)
    const path = store.paths(cwd).course
    const raw = await store.readJson(path, null)
    if (!raw) throw notFound('Course')
    const learner = applyLearnerPatch(normalizeCourse(raw).learner, patch)
    await store.writeJson(path, mergeCourseForWrite(raw, { learner }, now.toISOString()))
    return learner
  })
}

async function loadKp(cwd, kpId) {
  const path = store.paths(cwd).kp(id(kpId))
  await store.validateStorePaths(cwd)
  const raw = await store.readJson(path, null)
  if (!raw) throw notFound('Knowledge point')
  if (raw.id !== kpId) throw new Error('Mismatched knowledge point id')
  return raw
}

// A link is a locator, never a path to read from the tutor workspace.
// Notes validates and opens it through its own authenticated workspace API.
function validNoteLink(link) {
  return object(link) && Object.keys(link).length === 2 &&
    typeof link.workspaceId === 'string' && /^[a-f0-9]{64}$/.test(link.workspaceId) &&
    typeof link.path === 'string' && link.path.isWellFormed() && link.path.trim() === link.path &&
    Buffer.byteLength(link.path) <= 1024 && /\.(md|markdown)$/i.test(link.path) &&
    !/[\\<>:"|?*\x00-\x1f]/.test(link.path) && link.path.split('/').length <= 20 &&
    link.path.split('/').every(part => part && !part.startsWith('.') && !/[. ]$/.test(part) && Buffer.byteLength(part) <= 240)
}

export function saveNoteLink(cwd, { kpId, expected, previous, link }) {
  check(link === null || validNoteLink(link), 'Invalid Notes destination')
  check(previous === null || validNoteLink(previous), 'Invalid previous Notes destination')
  return writeSnapshot(cwd, async () => {
    const raw = await loadKp(cwd, kpId)
    const latest = noteSnapshot(raw)
    // An edit and a relink are separate operations. Check both without
    // invalidating the notebook revision used by existing tools.
    if (expected !== latest.revision || previous?.workspaceId !== latest.link?.workspaceId ||
        previous?.path !== latest.link?.path) throw conflict(await withNoteSourceLabels(cwd, latest))
    if (link === null) delete raw.noteLink
    else raw.noteLink = link
    await store.writeJson(store.paths(cwd).kp(kpId), raw)
    return withNoteSourceLabels(cwd, noteSnapshot(raw))
  }, () => readNoteSnapshot(cwd, kpId))
}

function noteSnapshot(raw) {
  const kp = normalizeKp(raw)
  const { id: kpId, title, status, statusSource, sources, servesCriteria, capability, evidence, notebook, legacyArchive } = kp
  return {
    ...(validNoteLink(raw.noteLink) ? { link: raw.noteLink } : {}),
    revision: notebookHash(kpId, title, notebook),
    view: { kpId, title, status, statusSource, verified: capability.verified, needsRefresh: kpNeedsRefresh(kp), sources, servesCriteria, capability, evidence, ...notebook, legacyArchive },
  }
}

export function readNoteSnapshot(cwd, kpId) {
  return store.withWorkspaceRead(cwd, async () => {
    const snapshot = noteSnapshot(await loadKp(cwd, kpId))
    const course = await store.readJson(store.paths(cwd).course, null)
    if (course && !route(course).has(kpId)) snapshot.detached = true
    return withNoteSourceLabels(cwd, snapshot)
  })
}

function editEntries(previous, args, stamp, refs) {
  const replace = args.entries !== undefined
  check(!replace || (args.upsertEntries === undefined && args.removeEntryIds === undefined), 'Use entries or incremental edits')
  const old = new Map(previous.map((entry) => [entry.id, entry]))
  const entries = replace ? new Map() : new Map(old)
  const touched = new Set()
  if (args.removeEntryIds !== undefined) {
    for (const key of list(args.removeEntryIds, 'removals', LIMITS.noteEntries).map(id)) {
      check(entries.delete(key), 'Unknown note entry')
      touched.add(key)
    }
  }
  const updates = replace ? args.entries : args.upsertEntries === undefined ? [] : args.upsertEntries
  for (const row of list(updates, 'entries', LIMITS.noteEntries)) {
    fields(row, ['id', 'kind', 'text', 'source', 'at'])
    const key = row.id === undefined ? 'n-' + randomUUID() : id(row.id)
    check(!touched.has(key), 'Duplicate note entry id')
    touched.add(key)
    const previous = old.get(key)
    check(NOTE_KINDS.includes(row.kind), 'Invalid note kind')
    const content = text(row.text, 'entry text', LIMITS.entryText)
    const source = row.source === undefined ? previous?.source : row.source === '' && previous?.source ? '' : reference(row.source)
    if (source && source !== previous?.source) refs.add(source)
    entries.set(key, { id: key, kind: row.kind, text: content, at: previous?.at ?? stamp, ...(source ? { source } : {}) })
  }
  return list([...entries.values()], 'entries', LIMITS.noteEntries)
}

export function saveNoteSnapshot(cwd, args, now = new Date()) {
  return writeSnapshot(cwd, async () => {
    fields(args, ['kpId', 'expected', 'intuition', 'entries', 'upsertEntries', 'removeEntryIds'])
    check(typeof args.expected === 'string', 'Expected revision is required')
    const raw = await loadKp(cwd, args.kpId)
    const latest = noteSnapshot(raw)
    if (args.expected !== latest.revision) throw conflict(await withNoteSourceLabels(cwd, latest))
    const stamp = now.toISOString(), refs = new Set()
    const notebook = {
      intuition: args.intuition === undefined ? latest.view.intuition : text(args.intuition, 'intuition', LIMITS.intuition, true),
      entries: editEntries(latest.view.entries, args, stamp, refs),
    }
    byteLimit(notebook, LIMITS.notebookMaxUtf8Bytes, 'NOTE_LIMIT_EXCEEDED')
    await checkReferences(cwd, refs)
    const next = mergeKpForWrite(raw, { notebook }, stamp)
    await store.writeJson(store.paths(cwd).kp(args.kpId), next)
    return withNoteSourceLabels(cwd, noteSnapshot(next))
  }, () => readNoteSnapshot(cwd, args.kpId))
}

// Every string from the workspace is untrusted, including titles, artifact
// names and old answers. Keep text literal when a Markdown viewer opens it.
function literalMarkdown(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\\\u0060*_[\]<>()!|#~&{}+]/gu, '\\$&')
    .replace(/^([ \t]*\d*)([.=-])/gmu, '$1\\$2').replace(/:\/\//g, '\\://')
}

// Export display labels only. Preserve evidence codes in the learner store
// and quote all learner-authored text through literalMarkdown as before.
const recordLabels = {
  zh: {
    aha: '灵感', pitfall: '踩坑', work: '练习', sources: '参考资料', evidence: '学习证据',
    verified: '已证实', unverified: '待证实', best: '最佳表现', recent: '最近表现', difficulty: '当前难点',
    levels: ['暂无独立完成证据', '仍需帮助', '独立完成', '独立迁移或延时复现', '稳定运用'],
    guided: '引导练习', independent: '独立练习', transfer: '迁移应用', recall: '回忆练习',
    learner_action: '学习者操作', tutor_observation: '导师观察', self_report: '自评',
    hint: '有提示', partial: '部分示范', demo: '完整示范', unassisted: '无提示',
    forgot: '未想起', hard: '回忆困难', good: '顺利想起', easy: '轻松想起',
    archive: '历史渐构记录（只读存档）', annotation: '个人批注', checked: '已校验', pos: '正例', neg: '反例',
  },
  en: {
    aha: 'Insight', pitfall: 'Pitfall', work: 'Practice', sources: 'Sources', evidence: 'Learning evidence',
    verified: 'Verified', unverified: 'Not yet verified', best: 'Best performance', recent: 'Latest performance',
    difficulty: 'Current challenge',
    levels: ['No independent evidence yet', 'Needs help', 'Independent', 'Transfer or delayed recall', 'Consistent application'],
    guided: 'Guided practice', independent: 'Independent practice', transfer: 'Transfer', recall: 'Recall',
    learner_action: 'Learner action', tutor_observation: 'Tutor observation', self_report: 'Self-assessment',
    hint: 'With a hint', partial: 'Partial demonstration', demo: 'Full demonstration', unassisted: 'Without hints',
    forgot: 'Forgot', hard: 'Difficult recall', good: 'Successful recall', easy: 'Easy recall',
    archive: 'Earlier work (read-only archive)', annotation: 'Personal comment', checked: 'Checked', pos: 'Example', neg: 'Counterexample',
  },
}

function noteLines(kp, heading, notebookOnly, sourceLabels, locale) {
  const labels = recordLabels[locale]
  const lit = literalMarkdown
  const cite = (ref) => lit(sourceLabels[ref] ?? ref)
  const { capability, evidence, notebook, legacyArchive } = kp
  const lines = [heading + ' ' + lit(kp.title)]
  if (kp.sources.length) lines.push('', labels.sources + ' · ' + kp.sources.map(cite).join(locale === 'en' ? ', ' : '、'))
  if (notebook.intuition) lines.push('', lit(notebook.intuition))
  if (notebook.entries.length) lines.push('')
  for (const entry of notebook.entries) {
    const label = labels[entry.kind]
    lines.push('- ' + label + ' · ' + lit(entry.text) + (entry.source ? ' · ' + cite(entry.source) : ''))
  }
  if (notebookOnly) return lines
  lines.push('', heading + '# ' + labels.evidence, '', capability.verified ? labels.verified : labels.unverified,
    '', labels.best + ' · ' + labels.levels[capability.peakLevel],
    '', labels.recent + ' · ' + labels.levels[capability.lastLevel])
  if (capability.activeDifficulty) lines.push('', labels.difficulty + ' · ' + lit(capability.activeDifficulty))
  for (const entry of evidence) {
    lines.push('- ' + [entry.at, labels[entry.kind], labels[entry.source],
      entry.assistance === 'none' ? labels.unassisted : labels[entry.assistance],
      entry.recall !== 'none' && labels[entry.recall], labels.levels[entry.level],
      entry.summary, entry.artifact].filter(Boolean).map(lit).join(' · '))
  }
  if (legacyArchive) {
    lines.push('', heading + '# ' + labels.archive)
    for (const model of legacyArchive.models) {
      lines.push('', heading + '## ' + lit(model.heading), '')
      if (model.statement) lines.push(lit(model.statement))
      if (model.annotation) lines.push('', labels.annotation + ' · ' + lit(model.annotation))
      for (const h of model.history) lines.push('- ' + [h?.at, h?.text ?? h].filter(Boolean).map(lit).join(' · '))
      for (const example of model.examples) {
        const sources = [...new Set([...strings(example?.sources), string(example?.source)].filter(Boolean))]
          .map((ref) => sourceLabels[ref] ?? ref)
        const content = example?.input === undefined && example?.output === undefined
          ? example?.text ?? JSON.stringify(example)
          : [example.input, example.output].map((value) => value ?? '').join(' → ')
        lines.push('- ' + [['pos', 'neg'].includes(example?.polarity) ? labels[example.polarity] : example?.polarity, example?.checked && labels.checked, content, ...sources].filter(Boolean).map(lit).join(' · '))
      }
    }
    for (const fact of legacyArchive.facts) lines.push('- ' + lit(fact.prompt) + ' → ' + lit(fact.answer))
  }
  return lines
}

export function exportNoteMarkdown(cwd, kpId, { notebookOnly = false, locale = 'zh' } = {}) {
  return store.withWorkspaceRead(cwd, async () => {
    if (kpId !== undefined) {
      const kp = normalizeKp(await loadKp(cwd, kpId))
      const sourceLabels = await resolveSourceLabels(cwd, collectKpSources(kp))
      const markdown = noteLines(kp, '#', notebookOnly, sourceLabels, locale).join('\n')
      if (notebookOnly) return { scope: 'notebook', title: kp.title, revision: notebookHash(kp.id, kp.title, kp.notebook), markdown }
      return { scope: 'kp', title: kp.title, filename: kp.id + '.md', markdown }
    }
    const { course, rawKps } = await loadMap(cwd)
    if (!course) throw notFound('Course')
    const normalized = new Map()
    const allSources = []
    for (const chapter of course.chapters) {
      for (const key of chapter.kpIds) {
        const raw = rawKps.get(key)
        if (!raw || normalized.has(key)) continue
        const kp = normalizeKp(raw)
        normalized.set(key, kp)
        allSources.push(...collectKpSources(kp))
      }
    }
    const sourceLabels = await resolveSourceLabels(cwd, allSources)
    const lines = ['# ' + literalMarkdown(course.goal)]
    for (const chapter of course.chapters) {
      lines.push('', '## ' + literalMarkdown(chapter.title))
      for (const key of chapter.kpIds) {
        const kp = normalized.get(key)
        if (kp) lines.push('', ...noteLines(kp, '###', false, sourceLabels, locale))
      }
    }
    return { scope: 'course', title: course.goal, filename: 'learn-notes.md', markdown: lines.join('\n') }
  })
}
