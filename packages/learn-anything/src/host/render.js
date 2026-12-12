/**
 * Read-only views. Each view is Markdown for the model (and a fallback for the
 * user) followed by one machine-readable marker the Web client renders as a card.
 * @module learn-anything/render
 */
import { LEVEL_LABEL, verified } from './mastery.js'
import { retryChains, retryStatus, RETRY_LABEL } from './retry.js'
import { quizAnswerExcerpt } from '../quiz/answer.js'

export const VIEW_MARKER = 'learn-anything:view'

const TAG_LABEL = { d: '#d 规述', e: '#e 例述', t: '#t 迁移', v: '#v 验证' }
const VERDICT_LABEL = { correct: '✓', partial: '△', wrong: '✗' }

export function marker(data) {
  // `--` cannot appear inside an HTML comment; escape it so the marker stays one comment.
  return `\n<!-- ${VIEW_MARKER} ${JSON.stringify(data).replace(/--/g, '-\\u002d')} -->`
}

/** Give the tutor a small reference to the validated view, without copying its payload. */
export function withCardReference(text, callId) {
  const labels = { outline: '学习路线', 'target-map': '我的理解', progress: '学习进度', feedback: '练习反馈', 'concept-compare': '概念对比', 'sql-lab': 'SQL 微实验' }
  const label = labels[parseView(text)?.view]
  if (!label || !callId) return text
  return `${text}\n\n展示卡片：在最终回答的合适位置，把下面引用原样独立成段，前后留空行；不要放在思考、工具调用前的过渡文字或代码块中。不必复述卡片，也不要复制工具中的导师私有内容。此引用只在本回合有效，之后要再展示请重新调用工具。\n[${label}](learn-card:${encodeURIComponent(callId)})`
}

function modelHeading(model) {
  if (model.type === 'discriminative') return `判别模型「${model.concept}」`
  return `联结模型「${model.input}」→「${model.output}」`
}

function cell(text) {
  return String(text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

function excerpt(value) {
  if (typeof value !== 'string') return ''
  return value.length <= 600 ? value : value.slice(0, 599).replace(/[\uD800-\uDBFF]$/u, '') + '…'
}

// A submission may contain the card author's prompts and options. It is never
// a learner-authored statement. Unverified legacy answers stay in the log.
function attempt(record) {
  return { question: excerpt(record.question), answer: verified(record) ? excerpt(quizAnswerExcerpt(record.answer)) : '' }
}

// retryChains already orders by recency. Show the most recent actionable
// correction first, then unconfirmed history, then independent passes.
const priority = { pending: 0, assisted: 0, unconfirmed: 1, independent: 2 }
export function retrySummaries(kp, verifications, limit = 5) {
  const chains = retryChains(verifications, undefined, [kp])
  const groups = new Map()
  for (const { original, latest, status } of chains.sort((a, b) => priority[a.status] - priority[b.status])) {
    // All fact cards share the information point's single summary.
    const key = kp.kind === 'information' ? undefined : original.modelId
    if (!groups.has(key)) groups.set(key, [])
    const group = groups.get(key)
    if (group.length >= limit) continue
    const summary = { ...attempt(original), status }
    if (['pending', 'assisted'].includes(status) && /^[\w-][\w.-]{0,79}$/u.test(original.id)) summary.retryOf = original.id
    if (latest.id !== original.id && verified(latest)) summary.latest = attempt(latest)
    group.push(summary)
  }
  return groups
}

// Verification examples in storage contain the examiner's answer key. Only
// a verified correct submission can supply the output for a public example.
export function publicExamples(model, records) {
  const correct = new Map(records.slice(-5).filter((v) => v.id && !v.retryOf && v.verdict === 'correct' && verified(v)).map((v) => [v.id, v]))
  const examples = []
  for (const e of model.targetMap.examples ?? []) {
    if (e.tag === 'v' || e.origin === 'verification' || e.verificationId) {
      const record = correct.get(e.verificationId)
      if (!record || !e.checked) continue
      const { question, answer } = attempt(record)
      if (question && answer) examples.push({ id: e.id, tag: 'v', input: question, output: answer, origin: 'verification', checked: true, sources: record.sources ?? [] })
    } else {
      examples.push({ id: e.id, tag: e.tag, polarity: e.polarity, input: e.input, output: e.output, origin: e.origin, checked: e.checked,
        sources: e.sources ?? (e.source ? [e.source] : []) })
    }
  }
  return examples
}

export function targetMapView(kp, verifications) {
  const own = verifications.filter((v) => v.kpId === kp.id)
  const summaries = retrySummaries(kp, own, 1)
  const byModel = Map.groupBy(own, (v) => v.modelId)
  const models = (kp.models ?? []).map((model) => {
    const review = summaries.get(model.id)?.[0]
    const records = (byModel.get(model.id) ?? []).slice(-5)
    return {
      id: model.id,
      ...(review ? { retrySummary: review } : {}),
      type: model.type,
      concept: model.concept,
      input: model.input,
      output: model.output,
      phase: model.phase,
      mastery: model.mastery ?? 'none',
      statement: model.targetMap.statement?.text ?? null,
      ...(model.targetMap.statement?.history?.length ? { history: model.targetMap.statement.history.slice(-6) } : {}),
      annotation: model.targetMap.annotation ?? '',
      examples: publicExamples(model, records),
      verifications: records.map((v) => ({ question: excerpt(v.question), verdict: v.verdict, sources: v.sources ?? [] })),
    }
  })
  const lines = [`## 渐构靶图：${kp.title}`, `阶段 ${kp.phase} · 掌握度 ${LEVEL_LABEL[kp.mastery ?? 'none']}`]
  if (kp.sources?.length) lines.push(`参考资料：${kp.sources.join('、')}`)
  for (const m of models) {
    lines.push('', `### ${modelHeading(m)}（${LEVEL_LABEL[m.mastery]}，${m.phase}）`)
    lines.push(`**上层（用户表述的${m.type === 'discriminative' ? '内涵' : '映射规律'}）**：${m.statement ?? '（待用户写出）'}`)
    if (m.retrySummary) lines.push('错题回看 · ' + RETRY_LABEL[m.retrySummary.status] + ' · ' + cell(m.retrySummary.question))
    lines.push('', '**下层（例子与验证）**')
    if (m.examples.length === 0) lines.push('（暂无例子）')
    else {
      lines.push('| 类型 | 输入 | 输出 | 来源 |', '|---|---|---|---|')
      for (const e of m.examples) {
        const tag = `${TAG_LABEL[e.tag] ?? e.tag}${e.polarity === 'neg' ? ' 反例' : e.polarity === 'pos' ? ' 正例' : ''}`
        lines.push(`| ${tag} | ${cell(e.input)} | ${cell(e.output)} | ${e.origin}${e.checked ? ' ✓校验' : ''}${e.sources.length ? ` · ${cell(e.sources.join('、'))}` : ''} |`)
      }
    }
    for (const v of m.verifications) lines.push(`- ${VERDICT_LABEL[v.verdict]} ${cell(v.question)}${v.sources.length ? ` · 依据：${cell(v.sources.join('、'))}` : ''}`)
  }
  if (kp.kind === 'information') lines.push('', '（信息类知识点：走记忆与闪卡复习，不建模型）')
  else if (models.length === 0) lines.push('', '（还没有模型）')
  const data = { view: 'target-map', kp: { id: kp.id, title: kp.title, kind: kp.kind, phase: kp.phase, mastery: kp.mastery ?? 'none' }, sources: kp.sources ?? [], models }
  const recall = summaries.get(undefined)?.[0]
  if (recall) {
    data.retrySummary = recall
    lines.push('错题回看 · ' + RETRY_LABEL[recall.status] + ' · ' + cell(recall.question))
  }
  return lines.join('\n') + marker(data)
}

export function outlineView(course, kps, freshness = null) {
  const byId = new Map(kps.map((kp) => [kp.id, kp]))
  const chapters = course.chapters.map((ch) => ({
    id: ch.id,
    title: ch.title,
    kps: ch.kpIds.map((id) => byId.get(id)).filter(Boolean).map((kp) => ({
      id: kp.id, title: kp.title, kind: kp.kind, phase: kp.phase, mastery: kp.mastery ?? 'none',
      estMinutes: kp.estMinutes, prerequisites: kp.prerequisites,
      ...(freshness?.get(kp.id) ? { freshness: freshness.get(kp.id) } : {}),
    })),
  }))
  const lines = [`## 学习路线：${course.goal}`, `状态：${course.status === 'planning' ? '规划中（待确认）' : course.status === 'done' ? '已完成' : '学习中'}`]
  chapters.forEach((ch, i) => {
    lines.push('', `### ${i + 1}. ${ch.title}`)
    for (const kp of ch.kps) {
      const pre = kp.prerequisites?.length ? `，前置：${kp.prerequisites.join('、')}` : ''
      const time = kp.estMinutes ? `，约 ${kp.estMinutes} 分钟` : ''
      lines.push(`- [${kp.kind === 'information' ? '信息' : '知识'}] ${kp.title}（${kp.id}）— ${LEVEL_LABEL[kp.mastery]}${time}${pre}`)
    }
  })
  if (course.resources?.length) {
    lines.push('', '### 资源')
    for (const r of course.resources) {
      const ref = /^https?:\/\//i.test(r.url) ? `[${r.title}](${r.url})` : `${r.title}（材料 ${r.url}）`
      lines.push(`- ${ref}${r.note ? ` — ${r.note}` : ''}`)
    }
  }
  const data = { view: 'outline', goal: course.goal, status: course.status, chapters, resources: course.resources ?? [] }
  return lines.join('\n') + marker(data)
}

export function progressView(course, kps, dueCards, weak) {
  const counts = { none: 0, novice: 0, proficient: 0, expert: 0 }
  for (const kp of kps) counts[kp.mastery ?? 'none']++
  const lines = [
    `## 学习进度：${course.goal}`,
    `知识点 ${kps.length} 个：${Object.entries(counts).map(([k, n]) => `${LEVEL_LABEL[k]} ${n}`).join(' · ')}`,
    `今日待复习：${dueCards.length} 项`,
  ]
  if (weak.length) {
    lines.push('', '### 薄弱点')
    for (const w of weak) lines.push(`- ${w.title}：${w.reason}`)
  }
  const data = { view: 'progress', goal: course.goal, counts, total: kps.length, due: dueCards.length, weak }
  return lines.join('\n') + marker(data)
}

/**
 * Feedback card data for one graded answer: what the learner sees right after grading.
 * Carries the verdict and the attribution type, never the examiner's feedback notes (those
 * guide the tutor's next move and may give away a counterexample).
 */
export function feedbackView({ kp, model, record, level, kpLevel, passed, flow, calibration, retry }) {
  return {
    view: 'feedback',
    id: record.id,
    ...(record.evidence?.quizId ? { quizId: record.evidence.quizId } : {}),
    kp: { id: kp.id, title: kp.title },
    model: model ? modelHeading(model) : null,
    questionType: record.questionType,
    verdict: record.verdict,
    attribution: record.verdict === 'correct' ? undefined : record.attribution,
    explainedRule: record.explainedRule,
    hintsUsed: record.hintsUsed,
    level,
    kpLevel,
    passed,
    difficulty: record.difficulty,
    confidence: record.confidence,
    sources: record.sources ?? [],
    ...(retry ? { retry: { id: retry.id, status: retryStatus(record), question: retry.question, answer: retry.answer, currentQuestion: record.question, currentAnswer: record.answer } } : {}),
    ...(record.novel === false ? { novel: false } : {}),
    calibration: calibration ?? undefined,
    flow: flow ? { next: flow.next, last: flow.last, reason: flow.reason, progress: flow.progress } : undefined,
  }
}

/** Extract the view payload from a tool result text, for the client and tests. */
export function parseView(text) {
  if (typeof text !== 'string') return null
  const start = text.lastIndexOf(`<!-- ${VIEW_MARKER} `)
  if (start < 0) return null
  const end = text.indexOf(' -->', start)
  if (end < 0) return null
  try {
    return JSON.parse(text.slice(start + VIEW_MARKER.length + 6, end))
  } catch {
    return null
  }
}
