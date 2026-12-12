// Shared by the interactive card and the evaluation learner; no browser dependencies.
import { classifyHelp, HELP_PREFIX } from '../host/help.js'

const CONFIDENCE = { sure: '稳', unsure: '有点把握', guess: '蒙的' }
export { HELP_PREFIX }
export const PRACTICE_MARKER = '用途：理解练习（不计掌握度）'

export function formatQuizAnswer({ id, title, answers, sources = [], confidence, hints = 0, retryOf, purpose }) {
  const lines = [`【作答】${title}`]
  if (purpose === 'practice') lines.push(PRACTICE_MARKER)
  for (const { prompt, value } of answers) lines.push(`· ${prompt} → ${value}`)
  if (CONFIDENCE[confidence]) lines.push(`把握：${CONFIDENCE[confidence]}`)
  if (sources.length) lines.push(`教材依据：${sources.join('、')}`)
  if (retryOf) lines.push(`重赛记录：${retryOf}`)
  lines.push(`提示：${hints} 次`, `（互动题 ${id}）`)
  return lines.join('\n')
}

export function parseQuizAction(text, activeQuizId) {
  const id = /（互动题 ([^，）\s]+)(?:，[^）]*)?）\s*$/.exec(text)?.[1]
  if (!id) {
    const help = activeQuizId && classifyHelp(text)
    return help === 'hint' || help === 'reveal' ? { id: activeQuizId, action: help === 'hint' ? 'help' : 'reveal' } : null
  }
  if (text.startsWith('【作答】')) return { id, action: 'answered', text }
  if (text.startsWith('【求提示】')) return { id, action: 'hint' }
  if (text.startsWith(HELP_PREFIX)) return { id, action: classifyHelp(text) === 'reveal' ? 'reveal' : 'help' }
  if (text.startsWith('【歇一会儿】')) return { id, action: 'break' }
  if (text.startsWith('【换题】太简单了')) return { id, action: 'harder' }
  if (text.startsWith('【换题】太难了')) return { id, action: 'easier' }
  return null
}

/** Keep the learner's answer readable without exposing the transport envelope. */
export function quizAnswerDisplay(text) {
  return text.split('\n').filter((line, index, lines) =>
    !(index === 0 && line.startsWith('【作答】')) &&
    !(index === lines.length - 1 && /^（互动题 [^）]+）\s*$/.test(line)) &&
    line !== PRACTICE_MARKER && !line.startsWith('教材依据：') && !line.startsWith('重赛记录：')
  ).join('\n').trim()
}

/** Retry comparisons show the reasoning alongside separate assessment facts. */
export function quizAnswerExcerpt(text) {
  if (typeof text !== 'string') return ''
  if (!text.startsWith('【作答】')) return text
  return quizAnswerDisplay(text).replace(/(?:\n把握：(稳|有点把握|蒙的))?\n提示：\d+ 次$/u, '')
}

/** Derive lifecycle from real user messages and successful quiz views, including replay. */
export function quizHistory(chat, id, settled) {
  const tasks = settled ?? []
  if (!settled) for (const turn of chat?.timeline?.turns.values() ?? []) {
    for (const entry of turn.data.get('learn-anything')?.views ?? []) {
      if (['quiz', 'flashcard', 'sql-lab'].includes(entry.view.view)) tasks.push(entry)
    }
  }
  tasks.sort((a, b) => a.seq - b.seq)
  const own = tasks.findLast(({ view }) => view.id === id)
  // Match the host's replay rule. Reissuing a formal question under a new id
  // carries help and reveals forward, never old answers or pause requests.
  const related = new Set([id])
  const body = own?.view.question?.replace(/\s+/gu, '')
  if (body && own.view.purpose !== 'practice') {
    for (const { view, seq } of tasks) {
      if (seq >= own.seq) break
      if (view.view === 'quiz' && view.question?.replace(/\s+/gu, '') === body) related.add(view.id)
    }
  }
  let active, next = 0, closed = null, answerText = null, hints = 0, helpRequests = 0, lastSeq = 0
  for (const node of chat?.legacy?.nodes ?? []) {
    if (node.kind !== 'user' && node.kind !== 'steering') continue
    if (closed) break
    // Typed requests have no id. Match the task open when the message arrived.
    while (next < tasks.length && tasks[next].seq < node.seq) active = tasks[next++].view.id
    const text = (node.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n').trim()
    const action = parseQuizAction(text, related.has(active) ? active : undefined)
    if (!action || !related.has(action.id)) continue
    if (action.id !== id && !['hint', 'help', 'reveal'].includes(action.action)) continue
    lastSeq = Math.max(lastSeq, node.seq)
    if (action.action === 'hint') hints++
    else if (action.action === 'help') helpRequests++
    else { closed = action.action; answerText = action.text ?? null }
  }
  if (!closed && own && tasks.at(-1).seq > own.seq) closed = 'superseded'
  return { closed, answerText, hints, helpRequests, lastSeq }
}
