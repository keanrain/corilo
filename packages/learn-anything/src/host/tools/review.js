// Due reviews, progress cards, and the Web composer's learning statistics.
import * as store from '../store.js'
import { meetsGate, verified } from '../mastery.js'
import { gateProgress } from '../flow.js'
import { due, emptyReviews, activeReviews, forgottenExamples, examplePracticeText } from '../review.js'
import { progressView } from '../render.js'
import { listMistakeChains, retryChains } from '../retry.js'
import { nextPractice } from '../next-practice.js'
import { quizAnswerExcerpt } from '../../quiz/answer.js'
import { str, ATTRIBUTION_LABEL, loadVerifications, learningKps, currentKp, describeModel } from './shared.js'

/** `YYYY-MM-DD HH:mm` in the host's local time zone (the learner's machine). */
export function localMinute(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * How long ago `then` was, as the learner would say it, in the host's local time zone:
 * 刚刚 / N 分钟前 / N 小时前 (same day) / 昨天 HH:mm / N 天前.
 */
export function timeAgo(then, now) {
  const minutes = Math.floor((now - then) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((day(now) - day(then)) / 86400000)
  if (days <= 0) return `${Math.floor(minutes / 60)} 小时前`
  if (days === 1) return `昨天 ${localMinute(then).slice(11)}`
  return `${days} 天前`
}

/**
 * Days in a row (host local time) with at least one answered question, ending today, or
 * yesterday while today has none yet (the streak is still alive until today ends).
 */
export function streakOf(verifications, now) {
  const days = new Set(verifications.map((v) => localMinute(new Date(v.at)).slice(0, 10)))
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const today = days.has(localMinute(day).slice(0, 10))
  if (!today) day.setDate(day.getDate() - 1)
  let streak = 0
  while (days.has(localMinute(day).slice(0, 10))) {
    streak++
    day.setDate(day.getDate() - 1)
  }
  return { streak, today }
}

export const reviewDue = {
  name: 'review_due',
  description:
    'List spaced-review items that are due. For a knowledge model, review means a NEW situation question from the examiner (never repeat an old one); ' +
    'for an information point, ask for unaided recall. Record formal answers with verification_record. ' +
    'Pass warmup=true only for a warm-up: return one due item, prioritizing unresolved confident misses, repeated errors, assisted retries and unconfirmed transfer.',
  parameters: {
    limit: { type: 'integer', description: '最多返回几项，默认 10' },
    warmup: { type: 'boolean', description: '热身只选一道已到期的题，优先复查选「稳」却答错、反复错、借助提示做对或迁移尚未独立通过的目标' },
  },
  readOnly: true,
  async execute(args, env) {
    const reviews = await store.readJson(store.paths(env.cwd).reviews, emptyReviews())
    const course = await store.readJson(store.paths(env.cwd).course, null)
    const records = await loadVerifications(env.cwd)
    const kps = await learningKps(env, records)
    const now = env.now()
    const queue = due(activeReviews(reviews, course, kps), now)
    const warm = args.warmup === true
    const dueItems = warm ? queue : queue.slice(0, args.limit ?? 10)
    if (!dueItems.length) return '今天没有到期的复习。'
    const pick = warm ? nextPractice(retryChains(records, course, kps), dueItems) : null
    const items = pick ? [pick.item] : dueItems
    // The tutor has no clock of its own: give it the time of each item's last answer so it
    // does not guess (「昨天那道」 for a question asked minutes ago).
    const lines = [`现在 ${localMinute(now)}。到期复习 ${items.length} 项：`]
    const byId = new Map(kps.map((kp) => [kp.id, kp]))
    for (const item of items) {
      const kp = byId.get(item.kpId)
      if (!kp) continue
      const model = item.modelId ? kp.models.find((m) => m.id === item.modelId) : null
      const last = item.card.last_review ? new Date(item.card.last_review) : null
      const when = last ? `（上次答题 ${timeAgo(last, now)}，${localMinute(last)}）` : ''
      lines.push(model
        ? `- ${kp.title} / ${model.id} ${describeModel(model)}${when}：请 examiner 出一道新情况题`
        : `- ${kp.title}（信息）${when}：用记忆卡提问`)
      if (pick) {
        const retry = pick.chain?.original
        lines.push(retry ? '热身只出一道。' + pick.advice :
          '按到期顺序热身，只出一道。' + (model ? '' : '先让学习者独立回忆，再揭晓答案。'))
        if (retry) lines.push(`quiz_show 和 verification_record 都传 retryOf=${retry.id}，目标 kpId=${retry.kpId}、${model ? 'modelId=' + retry.modelId : 'factId=' + retry.factId}。`)
        continue
      }
      if (model) {
        const history = records.filter((record) => record.kpId === kp.id && record.modelId === model.id)
        const latest = history.at(-1)
        if (latest?.verdict === 'wrong') {
          const examples = forgottenExamples(model, history, latest.id)
          if (examples.length) lines.push(examplePracticeText(examples))
        }
      }
    }
    return lines.join('\n')
  },
}

export const progressGet = {
  name: 'progress_get',
  description: 'Show the learner an overview card: mastery counts, due reviews, and weak points with reasons.',
  parameters: {},
  readOnly: true,
  async execute(_args, env) {
    const p = store.paths(env.cwd)
    const course = await store.requireCourse(env.cwd)
    const inOutline = new Set(course.chapters.flatMap((c) => c.kpIds))
    const verifications = await loadVerifications(env.cwd)
    const kps = (await learningKps(env, verifications)).filter((kp) => inOutline.has(kp.id))
    const reviews = await store.readJson(p.reviews, emptyReviews())
    const weak = []
    for (const kp of kps) {
      const wrong = verifications.filter((v) => v.kpId === kp.id && v.verdict !== 'correct')
      if (wrong.length >= 2 && !meetsGate(kp.mastery ?? 'none')) {
        const causes = [...new Set(wrong.map((v) => ATTRIBUTION_LABEL[v.attribution] ?? v.attribution).filter(Boolean))]
        weak.push({ id: kp.id, title: kp.title, reason: `${wrong.length} 次未答对${causes.length ? `，归因：${causes.join('、')}` : ''}` })
      }
    }
    return progressView(course, kps, due(activeReviews(reviews, course, kps), env.now()), weak)
  },
}

/**
 * The knowledge point the route is on and what is left before its next level, for the
 * learning overview. Null when every point is mastered or skipped. `gate` is absent
 * for information points and points without a model yet.
 */
function currentOf(course, kps, verifications, gate) {
  let kp
  try { kp = currentKp(course, kps) } catch { return null }
  if (!kp) return null
  const out = { id: kp.id, title: kp.title, phase: kp.phase, kind: kp.kind === 'information' ? 'information' : 'knowledge' }
  const model = kp.kind === 'information' ? null : kp.models.find((m) => m.phase !== 'mastered') ?? null
  if (model) {
    const progress = gateProgress(model, verifications.filter((v) => v.kpId === kp.id && v.modelId === model.id), model.mastery ?? 'none', gate)
    if (progress) out.gate = progress
  }
  return out
}

/**
 * The numbers behind the Web composer chip: reviews due now, the share of outline
 * knowledge points at 熟练 or above, and the daily streak.
 * Null when the workspace has no course.
 */
export async function learnStats(cwd, now, gate) {
  const p = store.paths(cwd)
  const course = await store.readJson(p.course, null)
  if (!course) return null
  const inOutline = new Set(course.chapters.flatMap((c) => c.kpIds))
  const verifications = await loadVerifications(cwd)
  const kps = (await learningKps({ cwd, gate }, verifications)).filter((kp) => inOutline.has(kp.id))
  const mastered = kps.filter((kp) => meetsGate(kp.mastery ?? 'none')).length
  const reviews = await store.readJson(p.reviews, emptyReviews())
  return {
    goal: course.goal,
    current: currentOf(course, kps, verifications, gate),
    due: due(activeReviews(reviews, course, kps), now).length,
    total: kps.length,
    mastered,
    percent: kps.length ? Math.round((mastered / kps.length) * 100) : 0,
    ...streakOf(verifications, now),
  }
}

export const mistakesGet = {
  name: 'mistakes_get',
  description: 'List one original mistake per unresolved retry chain, most recently attempted first. Only verified, unaided, non-guessed success in a new situation (or independent fact recall) resolves it. Test the same kpId/modelId/factId. Pass the original id as retryOf to both quiz_show and verification_record. Use normal grading rules.',
  parameters: { kpId: str('仅查看此知识点，可省略'), retryOf: str('复查请求中的原记录 id，只查这条，已独立通过则不再出题'), limit: { type: 'integer', description: '最多返回几项，默认 10，上限 30' } },
  readOnly: true,
  async execute(args, env) {
    const chains = await listMistakeChains(env.cwd, args)
    if (args.retryOf !== undefined && !chains.length) return '这条记录已通过复查或不在当前学习范围内。请刷新我的理解，不要换用其他错题。'
    if (!chains.length) return '目前没有可重赛的未解决错题。'
    const pick = nextPractice(chains)
    const items = chains.map(({ original, status }) => {
      const { id, kpId, modelId, factId, questionType, question, verdict } = original
      return { id, kpId, modelId, factId, questionType, question, verdict, status,
        ...(verified(original) ? { answer: quizAnswerExcerpt(original.answer) } : {}) }
    })
    const lines = [JSON.stringify(items)]
    if (pick) lines.push(`建议复查 ${pick.chain.original.id}。${pick.advice}`)
    lines.push('同一模型换新情境，同一记忆卡换成未揭晓的独立回忆题。quiz_show 和 verification_record 都传同一个 retryOf，值为原记录 id。辅助后做对或猜中仍需独立复查。')
    return lines.join('\n')
  },
}
