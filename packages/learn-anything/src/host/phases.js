/**
 * Teaching state machine, per model. Knowledge models run the five-step loop
 * (describe → assess → prescribe → build → verify); information goes through
 * memorize. Any phase may fall back to `describe` when the knowledge has to be split again.
 * @module learn-anything/phases
 */

export const KNOWLEDGE_PHASES = ['describe', 'assess', 'prescribe', 'build', 'verify', 'mastered']
export const INFORMATION_PHASES = ['describe', 'memorize', 'mastered']

const KNOWLEDGE_NEXT = {
  describe: ['assess'],
  assess: ['prescribe'],
  prescribe: ['build'],
  build: ['verify', 'prescribe'],
  verify: ['assess'],
  mastered: ['assess'],
}

const INFORMATION_NEXT = {
  describe: ['memorize'],
  memorize: ['mastered'],
  mastered: ['memorize'],
}

/** What the tutor may do in each phase; injected into status output so the model stays on track. */
export const PHASE_GUIDE = {
  describe: '只拆当前任务需要的知识或事实，用 kp_define_models 保存。',
  assess: '参考已有作答。没有起点就示范，有基础可试一道理解练习。只在有证据时用 diagnosis_record 记录。',
  prescribe: '选择能说明当前差别的例子。自造的关键例子先交 checker 校验，再用 target_map_update 保存。',
  build: '从实际做法或解释里找关键一步。需要表述时可用普通消息或「编辑我的理解」，只记本人原话。应用试点见 kp_set_phase。用户要求直接讲时完整示范。',
  verify: '愿意继续时用 examiner 出新情境题。求助不判题，揭晓后换题。收到真实作答后用 verification_record 独立判分。',
  memorize: '闪卡可自测。正式回忆使用未揭晓的题目和 verification_record（questionType=recall）。',
  mastered: '已达标，可按意愿继续或复习。',
}

export function phasesFor(kind) {
  return kind === 'information' ? INFORMATION_PHASES : KNOWLEDGE_PHASES
}

/**
 * Validate one phase change.
 * @returns null when allowed, otherwise the reason it is not.
 */
export function transitionError(kind, from, to) {
  const all = phasesFor(kind)
  if (!all.includes(to)) return `unknown phase ${JSON.stringify(to)} for ${kind}; phases: ${all.join(', ')}`
  if (from === to) return null
  if (to === 'describe') return null
  if (to === 'mastered') return 'mastered is set automatically by verification_record when the mastery gate is met'
  const next = (kind === 'information' ? INFORMATION_NEXT : KNOWLEDGE_NEXT)[from] ?? []
  if (!next.includes(to)) return `cannot go from ${from} to ${to}; allowed: ${[...next, 'describe'].join(', ')}`
  return null
}

/** The phase a knowledge point is in: that of its first unmastered model. */
export function kpPhase(kp) {
  if (kp.kind === 'information') return kp.phase ?? 'describe'
  if (kp.models.length === 0) return 'describe'
  const open = kp.models.find((m) => m.phase !== 'mastered')
  return open ? open.phase : 'mastered'
}
