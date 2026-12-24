/** Daily FSRS scheduling and selection of a short interleaved review. */
import { createEmptyCard, fsrs, Rating } from 'ts-fsrs'
import { kpFreshnessMap } from './model.js'
import { pickConfusablePartners } from './decision.js'

const scheduler = fsrs({ enable_short_term: false })
const ratings = { hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy }

export function emptyReviews() {
  return { version: 1, cards: {} }
}

/** A first independent solution starts a neutral baseline. Later exploration
 * doesn't reschedule it. An actual failed attempt still counts after a hint.
 */
export function reviewRating(event, independentSuccess, hasCard) {
  if (event.source === 'self_report' || event.assistance === 'demo') return null
  if (event.recall === 'forgot') return Rating.Again
  if (!independentSuccess) return null
  if (event.recall !== 'none') return ratings[event.recall]
  return !hasCard && ['independent', 'transfer'].includes(event.kind) ? Rating.Good : null
}

/** Advance just the current KP. Start from the most urgent legacy card if
 * present, leaving each of the original kp/model entries intact on disk.
 */
export function grade(reviews, kpId, rating, now = new Date(), previousCard) {
  const entry = Object.hasOwn(reviews.cards, kpId) ? reviews.cards[kpId] : { kpId }
  const prior = entry.card ?? previousCard
  const current = prior ? {
    ...prior,
    due: new Date(prior.due),
    last_review: prior.last_review ? new Date(prior.last_review) : undefined,
  } : createEmptyCard(now)
  const { card } = scheduler.next(current, now, rating)
  // safeId permits inherited names such as "__proto__".
  reviews.cards = { ...reviews.cards, [kpId]: { ...entry, card } }
  return card
}

function compareId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function relatedness(primary, other) {
  const sameChapter = primary.chapter === other.chapter
  const commonPrior = other.prerequisites.some(id => primary.prerequisites.includes(id))
  const commonGoal = other.servesCriteria.some(id => primary.servesCriteria.includes(id))
  return (sameChapter ? 4 : 0) + (commonPrior ? 3 : 0)
    + (commonGoal || other.lapses >= 1 || other.capability.activeDifficulty ? 2 : 0) + 1
}

const brief = ({ id, title, notebook }) => ({ id, title, intuition: notebook.intuition })

/** Runs after the read snapshot has closed. Only bounded, active candidates
 * reach the optional ranking service. Preserve local order on failure.
 */
export async function selectInterleaveGroup({ course, kps, reviews, now, limit = 5, signal, config, service }) {
  const chapter = new Map()
  for (const ch of course?.chapters ?? []) for (const id of ch.kpIds) chapter.set(id, ch.id)
  const freshness = kpFreshnessMap(reviews, course, kps, now)
  const active = kps.filter(kp => chapter.has(kp.id) && kp.status !== 'skipped').map(kp => {
    const info = freshness.get(kp.id)
    return {
      ...kp, chapter: chapter.get(kp.id), freshness: info?.freshness, dueAt: info?.dueAt,
      lapses: info?.card?.lapses ?? 0, lastAt: kp.capability.lastAt ?? info?.card?.last_review,
    }
  })
  const urgency = (a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt)
    || b.lapses - a.lapses || Number(Boolean(b.capability.activeDifficulty)) - Number(Boolean(a.capability.activeDifficulty))
    || compareId(a, b)
  const due = active.filter(kp => kp.freshness === 'due').sort(urgency)
  const primary = due[0]
  if (!primary) {
    const fading = active.filter(kp => kp.freshness === 'fading').sort(urgency).slice(0, Math.min(2, limit))
    return { dueCount: 0, primary: null, interleavePartners: [], fading, partnersFromDecisions: false }
  }

  const candidates = active.filter(kp => kp !== primary && (kp.capability.peakLevel >= 1 || kp.status !== 'unread'))
  candidates.sort((a, b) => relatedness(primary, b) - relatedness(primary, a) || compareId(a, b))
  const slots = Math.min(2, limit - 1)
  let interleavePartners = candidates.slice(0, slots)
  let partnersFromDecisions = false
  if (slots && candidates.length > slots && config?.enabled && typeof service?.decide === 'function') {
    const choices = candidates.slice(0, 20)
    const ids = await pickConfusablePartners({
      primary: brief(primary), candidates: choices.map(brief), limit: 2, config, service, signal,
    })
    if (ids?.length) {
      const picked = [...new Set(ids)].map(id => choices.find(kp => kp.id === id)).filter(Boolean)
      if (picked.length) {
        interleavePartners = picked.slice(0, slots)
        partnersFromDecisions = true
      }
    }
  }
  const remaining = due.slice(1).filter(kp => !interleavePartners.includes(kp)).slice(0, limit - 1 - interleavePartners.length)
  return { dueCount: due.length, primary, interleavePartners, remaining, partnersFromDecisions }
}
