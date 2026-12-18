/** One live question per tutor session. Only DSH tool results persist.
 * No learner transaction or workspace lock is held while waiting for input. */
import { randomUUID } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

const line = limit => z.string().trim().min(1).max(limit)
// DSH automatically selects options bearing this suffix. Exercises start blank.
const recommended = /(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)$/iu
const choices = z.array(line(320).refine(label => !recommended.test(label))).min(2).max(8).refine(items => new Set(items).size === items.length)
const promptSchema = z.object({
  kind: z.enum(['single_choice', 'multiple_choice', 'reflection']),
  question: line(2000), topic: line(100).optional(), hint: line(700).optional(),
  options: choices.optional(),
}).strict().refine(q => (q.kind === 'reflection') === !q.options)
const feedbackSchema = z.object({
  questionId: line(100), takeaway: line(180), explanation: line(2000),
  contrast: line(900).optional(), reference: line(2000).optional(),
}).strict()
const text = { type: 'string' }
const required = { ...text, required: true }
const live = new WeakMap()
const bad = () => Object.assign(new Error('Invalid answer for this question.'), { status: 400 })

function answerFor(prompt, fields) {
  const { action, selected, answer } = fields
  if (action === 'skip' || action === 'explain') {
    if (selected !== undefined || answer !== undefined) throw bad()
    return { action }
  }
  if (action !== 'answer') throw bad()
  if (prompt.kind === 'reflection') {
    if (selected !== undefined || !line(6000).safeParse(answer).success) throw bad()
    return { action, answer: answer.trim() }
  }
  if (answer !== undefined || !Array.isArray(selected) || !selected.length ||
      (prompt.kind === 'single_choice' && selected.length !== 1) ||
      selected.length > prompt.options.length || new Set(selected).size !== selected.length ||
      !selected.every(n => Number.isInteger(n) && n >= 0 && n < prompt.options.length)) throw bad()
  return { action, selected: selected.map(n => prompt.options[n]) }
}

// The Web API uses the same live Session object as the calling agent. A new
// random receipt protects a later question even if the provider reuses a call ID.
export function interact(session, args) {
  const item = live.get(session)
  if (!item || item.closed || args.callId !== item.callId || session.header.cwd !== item.cwd) return { status: 'unavailable' }
  if (args.action === 'open') {
    clearTimeout(item.fallback)
    return { status: 'ready', questionId: item.id, prompt: item.prompt, hinted: item.hinted }
  }
  if (args.questionId !== item.id) return { status: 'unavailable' }
  if (args.action === 'hint') {
    if (!item.prompt.hint || args.answer !== undefined || args.selected !== undefined) throw bad()
    item.hinted = true
    return { status: 'hinted' }
  }
  const answer = answerFor(item.prompt, args)
  item.close(answer)
  return { status: 'accepted' }
}

async function nativeAnswer(ctx, exec, prompt, id) {
  const service = ctx.get('userQuestions')
  if (!service) throw new Error('No interactive panel available. Ask in plain text and wait for a reply.')
  const { answers } = await service.ask({
    agent: exec.agent, signal: exec.signal,
    questions: [{
      id, question: prompt.question, ...(prompt.topic ? { header: prompt.topic } : {}),
      ...(prompt.options ? { options: prompt.options.map(label => ({ label })), multiSelect: prompt.kind === 'multiple_choice' } : {}),
    }],
  })
  const result = answers.find(a => a.id === id)
  if (!result) throw bad()
  const selected = result.selected ?? []
  if (!Array.isArray(selected) || selected.some(value => !prompt.options?.includes(value)) ||
      new Set(selected).size !== selected.length || (prompt.kind === 'single_choice' && selected.length > 1) ||
      (result.custom != null && typeof result.custom !== 'string')) throw bad()
  const answer = result.custom?.trim()
  if (answer?.length > 6000) throw bad()
  if (!selected.length && !answer) return { action: 'skip' }
  return { action: 'answer', ...(selected.length ? { selected } : {}), ...(answer ? { answer } : {}) }
}

async function ask(ctx, exec, session, prompt) {
  if (live.has(session)) throw new Error('Please finish the current question first.')
  const id = randomUUID()
  const { signal, callId } = exec
  signal.throwIfAborted()
  const { promise, resolve, reject } = Promise.withResolvers()
  const item = { id, callId, prompt, cwd: session.header.cwd, hinted: false, closed: false,
    close(answer) {
      item.closed = true
      resolve(answer)
    },
  }
  const cancel = () => { item.closed = true; reject(signal.reason) }
  signal.addEventListener('abort', cancel, { once: true })
  live.set(session, item)
  // An earlier client, a collapsed tool row or a non-Web agent can still use
  // DSH's native answer provider. The two surfaces never accept answers together.
  item.fallback = setTimeout(() => item.close(null), 3500)
  try {
    const reply = (await promise) ?? await nativeAnswer(ctx, exec, prompt, id)
    signal.throwIfAborted()
    return { kind: 'answer', questionId: id, prompt, hinted: item.hinted, ...reply }
  } finally {
    clearTimeout(item.fallback)
    live.delete(session)
    signal.removeEventListener('abort', cancel)
  }
}

function latestInteraction(session) {
  // Feedback is bound to the last submitted question of this turn. The model
  // cannot supply or replace the learner's text, help state or original prompt.
  for (let seq = session.seq - 1; seq >= 0 && seq >= session.seq - 256; seq--) {
    const event = session.eventAt(seq)
    if (event?.type === 'user/message') break
    if (event?.type !== 'tool/result') continue
    const item = event.data?.meta?.learnInteraction
    if (item) return item
  }
}

function previousAnswer(session, id) {
  const item = latestInteraction(session)
  if (item?.kind === 'answer' && item.questionId === id && item.action !== 'skip') return item
  throw new Error('Feedback requires the latest answer or explanation request in this turn. Do not grade a skip or repeat feedback.')
}

// Guard evidence immediately following an exercise, including its feedback.
// Normal dialogue starts a new evidence window. No automatic grading or writes.
export function checkPracticeEvidence(session, args) {
  const item = latestInteraction(session)
  const reply = item?.kind === 'feedback' ? item.original : item
  if (!reply) return
  if (reply.action !== 'answer') throw new Error('Skipping or requesting a solution provides no learner evidence.')
  if (reply.prompt.kind !== 'reflection') throw new Error('Selecting an option alone is not learning evidence. Wait for an explanation or work.')
  if (reply.hinted && (args.assistance === 'none' || !['guided', 'recall'].includes(args.kind) ||
      !['none', 'forgot'].includes(args.recall ?? 'none') || (args.kind === 'recall' && !args.assistance))) {
    throw new Error('A hint was used. Do not credit independent work or successful recall.')
  }
}

function workspace(exec) {
  const session = exec.agent?.session
  if (!session?.header?.cwd || session.header.origin === 'subagent' || session.header.delegationDepth > 0) {
    throw new Error('A tutor workspace is required')
  }
  return session
}

const output = {
  schema: { type: 'json' },
  render: (_args, item) => [{ type: 'text', text: item.kind === 'feedback' ? 'Feedback displayed. Do not repeat it.' :
    JSON.stringify({ questionId: item.questionId, action: item.action, selected: item.selected, answer: item.answer, hinted: item.hinted }) }],
  presentationMeta: (_args, item) => ({ learnInteraction: item }),
}

export function registerPractice(ctx) {
  ctx.tools.register(defineTool({
    name: 'learn_question', output,
    description: 'Ask ONE self-contained learning question and wait for the learner. Do NOT call on every turn or before teaching: first explain the intuition and a minimal example, and only ask about concepts already taught in this conversation or shown directly in the question—never quiz unlearned background knowledge. Step difficulty gradually (simple recognition -> single-variable tweak -> independent application) and avoid back-to-back questions unless the learner explicitly asks for drill practice. Use this for exercises with options instead of printing choices; for reflection omit options. No solution or correct flag. After an answer or explain use learn_feedback with the returned questionId. On skip, move on without grading.',
    parameters: {
      kind: { ...required, enum: ['single_choice', 'multiple_choice', 'reflection'] },
      question: required, topic: text, hint: { ...text, description: 'Optional non-revealing clue.' },
      options: { type: 'array', items: text, description: '2–8 distinct choices without letter/number prefixes. Required except reflection.' },
    },
    isConcurrencySafe: () => false,
    execute(args, exec) {
      const prompt = promptSchema.safeParse(args)
      if (!prompt.success) throw new Error('Provide one question and 2–8 distinct labels without recommendation suffixes, or reflection with no options.')
      return ask(ctx, exec, workspace(exec), prompt.data)
    },
  }))
  ctx.tools.register(defineTool({
    name: 'learn_feedback', output,
    description: 'Show concise feedback on the latest learn_question response in this turn. Give the key distinction and why. Never fabricate a response, score a skip, or treat a click or demonstration as mastery. Does not write progress.',
    parameters: {
      questionId: required, takeaway: { ...required, description: 'One short conclusion or observation.' },
      explanation: required, contrast: { ...text, description: 'Optional distinction the learner may have missed.' },
      reference: { ...text, description: 'Optional worked solution, initially collapsed.' },
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const parsed = feedbackSchema.safeParse(args)
      if (!parsed.success) throw new Error('Provide a short takeaway and explanation for the returned questionId.')
      const original = previousAnswer(workspace(exec), parsed.data.questionId)
      return { kind: 'feedback', original, ...parsed.data }
    },
  }))
}
