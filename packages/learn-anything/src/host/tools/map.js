/** Course planning, incremental progress and a separate resume anchor. */
import {
  DOMAINS, KP_STATUSES, CRITERION_STATUSES, applyLearnerPatch, buildResume, patchLearnerProfile,
  readMapSnapshot, saveMapSnapshot, saveResumeSnapshot,
} from '../model.js'

const string = { type: 'string' }
const required = { type: 'string', required: true }
const strings = { type: 'array', items: string }
const object = (properties) => ({ type: 'object', additionalProperties: false, properties })
const rows = (properties) => ({ type: 'array', items: object(properties) })
const nullable = (schema) => ({ oneOf: [schema, { type: 'null' }] })
const line = (value) => value.replace(/[\r\n]+/g, ' ')

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400, code: 'INVALID_REQUEST' })
}

function describeMap(view, receipt) {
  if (!view) return { text: '学习地图 · 尚无课程。临时提问可以直接解答。', stats: null }
  const { goal, resume, learner, stats, capstone, chapters, domain } = view
  const lines = [receipt ?? `学习地图 · ${line(goal)}（${stats.mastered}/${stats.total} 已证实）`]
  if (resume) {
    lines.push(`接着上次学 [${resume.kpId}] ${resume.headline}`)
    if (resume.lastAccomplished) lines.push(`上次完成了${resume.lastAccomplished}`)
    if (resume.nextStep) lines.push(`下一步 ${resume.nextStep}`)
    if (resume.openQuestion) lines.push(`待解问题 ${resume.openQuestion}`)
    if (resume.artifacts.length) lines.push(`实作 ${resume.artifacts.join('、')}`)
  }
  const current = stats.current
  lines.push(`${domain} · ${current ? `建议从 [${current.id}] ${current.title} 开始` : '路线已走完'} · ${stats.due} 项到期`)
  if (capstone) {
    lines.push(`终局任务 ${capstone.task}`)
    for (const row of capstone.criteria) lines.push(`- [${row.id} ${row.status}] ${row.text}${row.note ? `（${row.note}）` : ''}`)
  }
  if (learner.background) lines.push(`基础 ${learner.background}`)
  if (learner.style) lines.push(`偏好 ${learner.style}`)
  if (learner.strengths.length) lines.push(`擅长 ${learner.strengths.join('、')}`)
  if (learner.watchouts.length) lines.push(`留意 ${learner.watchouts.join('、')}`)
  if (!receipt) {
    for (const chapter of chapters) {
      lines.push(chapter.title)
      for (const kp of chapter.kps) {
        const status = kp.verified ? '已证实' : kp.statusSource === 'learner' ? '自评' : '待证实'
        const context = [
          kp.prerequisites.length && `先修 ${kp.prerequisites.join(', ')}`,
          kp.servesCriteria.length && `对应 ${kp.servesCriteria.join(', ')}`,
          kp.activeDifficulty,
        ].filter(Boolean)
        lines.push(`- [${kp.id}] ${kp.title}（${[kp.status, status, ...context].join(' · ')}）`)
      }
    }
    for (const resource of view.resources) lines.push(`- ${resource.title} ${resource.url} ${resource.note}`)
  }
  return { text: lines.join('\n'), stats }
}

async function update(args, cwd, now, options) {
  const state = await readMapSnapshot(cwd, now, options)
  if (!state) invalid('先用 learn_map(save) 保存课程。')
  let { view } = state
  const { kpId, status, criterion, learnerPatch } = args
  const kps = view.chapters.flatMap(ch => ch.kps)
  // Legacy JSON has a serial write queue but no multi-file rollback. Check
  // every dependent edit before saving a criterion or changing a KP's status.
  if (learnerPatch !== undefined) applyLearnerPatch(view.learner, learnerPatch)
  const resume = args.resume === undefined ? undefined : buildResume(args.resume, {
    kps, stats: view.stats, resume: view.resume,
  }, now.toISOString())
  const patch = {}
  let label
  if (kpId !== undefined || status !== undefined) {
    const kp = kps.find(kp => kp.id === kpId)
    if (!kp || !KP_STATUSES.includes(status)) invalid('更新节点状态需要有效的 kpId 和 status。')
    patch.kpStatus = { id: kpId, status }
    label = kp.title
  }
  if (criterion !== undefined) {
    const target = view.capstone?.criteria.find((c) => c.id === criterion?.id)
    if (!target || !CRITERION_STATUSES.includes(criterion.status)) invalid('请检查 criterion.id 与 criterion.status。')
    const criteria = view.capstone.criteria.map(row => row !== target ? row : {
      ...row, status: criterion.status, ...(criterion.note !== undefined ? { note: criterion.note } : {}),
    })
    patch.capstone = { task: view.capstone.task, criteria }
    label ??= target.text
  }
  if (label !== undefined) view = (await saveMapSnapshot(cwd, { patch }, now, options)).view
  if (learnerPatch !== undefined) {
    view.learner = await patchLearnerProfile(cwd, learnerPatch, now)
    label ??= '学习偏好'
  }
  if (resume !== undefined) {
    const saved = await saveResumeSnapshot(cwd, resume, now, options)
    view = { ...view, ...saved }
    label ??= '接着上次学'
  }
  if (label === undefined) invalid('更新时请提供节点状态、criterion、learnerPatch 或 resume。')
  return describeMap(view, `学习地图 · 已更新「${line(label)}」`)
}

export const learnMap = {
  name: 'learn_map',
  description: 'Read the course and resume point, save a complete map (goal and chapters required, reuse stable ids), or update a status, criterion, learner profile or resume point. Status changes do not verify mastery.',
  parameters: {
    action: { ...required, enum: ['read', 'save', 'update'] },
    goal: { ...string, description: 'What the learner wants to do independently, 1–300 characters.' },
    domain: { ...string, enum: DOMAINS },
    capstone: object({ task: required, criteria: { ...strings, required: true } }),
    learner: object({ background: string, style: string, strengths: strings, watchouts: strings }),
    chapters: rows({
      title: required,
      kps: {
        ...rows({
          id: required, title: required, prerequisites: strings, servesCriteria: strings,
          sources: { ...strings, description: 'Imported material block IDs (m-…#n) or HTTP(S) URLs.' },
        }),
        required: true,
      },
    }),
    resources: rows({ title: required, url: required, note: string }),
    kpId: string,
    status: { ...string, enum: KP_STATUSES },
    criterion: object({ id: required, status: { ...required, enum: CRITERION_STATUSES }, note: string }),
    learnerPatch: object({ background: string, style: string, addStrength: string, addWatchout: string, removeWatchout: string }),
    resume: {
      ...nullable(object({
        kpId: nullable(string), headline: string, lastAccomplished: string, nextStep: string, openQuestion: string,
        artifacts: { ...strings, description: 'Workspace-relative paths to work in progress.' },
      })),
      description: 'Use with update to set a continuation point or clear it with null.',
    },
  },
  isReadOnly: ({ action }) => action === 'read',
  async execute(args, env) {
    const { cwd, decisionsActive } = env
    const now = env.now()
    const options = { decisionsActive, statusSource: 'system' }
    if (args.action === 'read') return describeMap((await readMapSnapshot(cwd, now, options))?.view)
    if (args.action === 'update') return update(args, cwd, now, options)
    if (args.action !== 'save' || !args.goal || !Array.isArray(args.chapters)) invalid('learn_map(save) 需要 goal 和 chapters。')
    if (args.resume !== undefined || args.learnerPatch !== undefined) invalid('请用 learn_map(update) 更新 resume 或 learnerPatch。')

    // Profile and layout share this transaction but have distinct revision scopes.
    const patch = { goal: args.goal, chapters: args.chapters }
    for (const field of ['domain', 'capstone', 'resources']) if (args[field] !== undefined) patch[field] = args[field]
    if (args.learner !== undefined) {
      const current = await readMapSnapshot(cwd, now, options)
      applyLearnerPatch(current?.view.learner, args.learner)
    }
    const { view } = await saveMapSnapshot(cwd, { patch }, now, options)
    if (args.learner !== undefined) view.learner = await patchLearnerProfile(cwd, args.learner, now)
    const receipt = `学习地图 · 已保存「${line(view.goal)}」（${view.stats.total} 站）`
    return { ...describeMap(view, receipt), didSaveGoal: view.goal }
  },
}
