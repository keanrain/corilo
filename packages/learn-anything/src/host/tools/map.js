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

function describeMap(view, revision, receipt) {
  if (!view) return { text: '学习路线 · 尚无课程。临时提问可以直接解答。', stats: null }
  const { goal, resume, learner, stats, capstone, chapters, domain } = view
  const lines = [receipt ?? `学习路线 · ${line(goal)}（${stats.mastered}/${stats.total} 已证实）`]
  if (resume) {
    lines.push(`接着上次学 [${resume.kpId}] ${resume.headline}`)
    if (resume.lastAccomplished) lines.push(`上次完成了${resume.lastAccomplished}`)
    if (resume.nextStep) lines.push(`下一步 ${resume.nextStep}`)
    if (resume.openQuestion) lines.push(`待解问题 ${resume.openQuestion}`)
    if (resume.artifacts.length) lines.push(`实作 ${resume.artifacts.join('、')}`)
  }
  // The DSH renderer forwards text only. Put the revision before the long
  // outline so even a compacted result can carry the edit precondition.
  if (revision) lines.push('expected=' + revision)
  const current = stats.current
  const finished = stats.total > 0 && stats.mastered === stats.total
  const next = current ? `建议从 [${current.id}] ${current.title} 开始` : (finished ? '路线已证实' : '暂无待学习的知识点')
  lines.push(`${domain} · ${next} · ${stats.due} 项到期`)
  if (capstone) {
    lines.push(`终局任务 ${capstone.task}`)
    for (const row of capstone.criteria) lines.push(`- [${row.id} ${row.status}] ${row.text}${row.note ? `（${row.note}）` : ''}`)
  }
  if (learner.background) lines.push(`基础 ${learner.background}`)
  if (learner.style) lines.push(`偏好 ${learner.style}`)
  if (learner.strengths.length) lines.push(`擅长 ${learner.strengths.join('、')}`)
  if (learner.watchouts.length) lines.push(`留意 ${learner.watchouts.join('、')}`)
  if (!receipt) {
    const labels = view.sourceLabels ?? {}
    const cite = (ref) => labels[ref] ? `${labels[ref]} [${ref}]` : ref
    for (const chapter of chapters) {
      lines.push('[' + chapter.id + '] ' + chapter.title)
      for (const kp of chapter.kps) {
        const status = kp.verified ? '已证实' : kp.statusSource === 'learner' ? '自评' : '待证实'
        const context = [
          kp.prerequisites.length && `先修 ${kp.prerequisites.join(', ')}`,
          kp.servesCriteria.length && `对应 ${kp.servesCriteria.join(', ')}`,
          kp.sources.length && `材料 ${kp.sources.map(cite).join(', ')}`,
          kp.activeDifficulty,
        ].filter(Boolean)
        lines.push(`- [${kp.id}] ${kp.title}（${[kp.status, status, ...context].join(' · ')}）`)
      }
    }
    for (const resource of view.resources) lines.push(`- ${resource.title} ${cite(resource.url)} ${resource.note}`)
  }
  return { text: lines.join('\n'), stats, ...(revision && { revision }) }
}

function requireRevision(expected) {
  if (!expected) invalid('请先用 learn_map(read) 读取现有路线，核对用户的修改，再传入返回的 expected。')
}

async function update(args, cwd, now, options) {
  const state = await readMapSnapshot(cwd, now, options)
  if (!state) invalid('先用 learn_map(save) 保存课程。')
  let { view, revision } = state
  const { kpId, status, criterion, learnerPatch } = args
  const kps = view.chapters.flatMap(ch => ch.kps)
  // Validate dependent edits before saving a criterion or changing a KP's status.
  if (learnerPatch !== undefined) {
    if (learnerPatch?.strengths !== undefined || learnerPatch?.watchouts !== undefined) {
      invalid('请通过 addStrength、addWatchout 或 removeWatchout 逐项修改。')
    }
    applyLearnerPatch(view.learner, learnerPatch)
  }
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
  if (label !== undefined) {
    requireRevision(args.expected)
    const saved = await saveMapSnapshot(cwd, { patch, expected: args.expected }, now, options)
    view = saved.view
    revision = saved.revision
  } else if (args.expected !== undefined && args.expected !== revision) {
    throw Object.assign(new Error('路线已变化，请重新读取 learn_map(read)。'), { status: 409, code: 'REVISION_CONFLICT' })
  }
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
  // An unversioned bookmark/profile receipt omits the outline. It cannot
  // authorize a full replacement of a route the tutor may not have seen.
  return describeMap(view, args.expected ? revision : undefined, `学习路线 · 已更新「${line(label)}」`)
}

export const learnMap = {
  name: 'learn_map',
  managesReadTransaction: true,
  description: 'Read the course and resume point, save the current map snapshot (goal and chapters required, reuse stable ids—for new or broad topics, start small with 1 focused stage of 2–4 nodes instead of a full textbook syllabus, and append later chapters on demand), or update a status, criterion, learner profile or resume point. Status changes do not verify mastery.',
  parameters: {
    action: { ...required, enum: ['read', 'save', 'update'] },
    expected: { ...string, description: 'Copy expected from learn_map(read) to replace an existing route or change a node status or criterion. On conflict, read and reconcile before editing.' },
    goal: { ...string, description: 'What the learner wants to do independently, 1–300 characters.' },
    domain: { ...string, enum: DOMAINS },
    capstone: object({
      task: required,
      criteria: { type: 'array', required: true, items: { oneOf: [string, object({ id: required, text: required })] } },
    }),
    learner: { ...object({ background: string, style: string, strengths: strings, watchouts: strings }), description: 'New courses only. For existing courses, use update with learnerPatch.' },
    chapters: rows({
      id: string, title: required,
      kps: {
        ...rows({
          id: required, title: required, prerequisites: strings, servesCriteria: strings,
          renameFrom: { ...string, description: 'For an intentional rename of the same topic, supply its exact prior title. Give new topics new IDs.' },
          restore: { type: 'boolean', description: 'To restore a removed topic and its prior work, supply its original ID and title and set restore to true.' },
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
    if (args.action === 'read') {
      const snapshot = await readMapSnapshot(cwd, now, options)
      return describeMap(snapshot?.view, snapshot?.revision)
    }
    if (args.action === 'update') return update(args, cwd, now, options)
    if (args.action !== 'save' || !args.goal || !Array.isArray(args.chapters)) invalid('learn_map(save) 需要 goal 和 chapters。')
    if (args.resume !== undefined || args.learnerPatch !== undefined) invalid('请用 learn_map(update) 更新 resume 或 learnerPatch。')

    // Profile and layout share this transaction but have distinct revision scopes.
    const patch = { goal: args.goal, chapters: args.chapters }
    for (const field of ['domain', 'capstone', 'resources']) if (args[field] !== undefined) patch[field] = args[field]
    if (!args.expected && await readMapSnapshot(cwd, now, options)) requireRevision(args.expected)
    if (args.learner !== undefined) {
      if (args.expected !== undefined) invalid('已有课程请通过 learn_map(update) 的 learnerPatch 逐项更新学习偏好。')
      applyLearnerPatch(undefined, args.learner)
    }
    const { view, revision } = await saveMapSnapshot(cwd, { patch, expected: args.expected }, now, options)
    if (args.learner !== undefined) view.learner = await patchLearnerProfile(cwd, args.learner, now)
    const receipt = `学习路线 · 已保存「${line(view.goal)}」（${view.stats.total} 个知识点）`
    return { ...describeMap(view, revision, receipt), didSaveGoal: view.goal }
  },
}
