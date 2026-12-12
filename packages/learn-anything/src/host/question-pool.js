/**
 * In-memory per-session candidate pool for prefetched examiner questions.
 * Keeps unused pre-generated questions available if difficulty shifts temporarily,
 * avoiding redundant examiner round trips when the staircase returns to that level.
 */

import { randomBytes } from 'node:crypto'
import { QUESTION_TYPES } from './mastery.js'

const MAX_PER_SESSION = 6
const MAX_SESSIONS = 50
const pools = new Map()
// One private answer key per active session. Never serialized in the quiz view.
// On restart, expiry or eviction the original question still works with the examiner.
const shown = new Map()
const MAX_AGE = 30 * 60 * 1000
const fresh = item => item && Date.now() - item.storedAt < MAX_AGE

function privateKey(text, parsed) {
  // Require a single unambiguous set of examiner fields. A quoted second
  // question, grading response or incomplete generation cannot produce a key.
  const fields = new Map()
  const headers = [...text.matchAll(/^【(题目|题型|玩法|难度|标准答案|判分要点|依据|新颖性|提示|互动)】/gmu)]
  for (const [i, match] of headers.entries()) {
    if (fields.has(match[1])) return
    fields.set(match[1], text.slice(match.index + match[0].length, headers[i + 1]?.index).trim())
  }
  const output = fields.get('标准答案'), ui = fields.get('互动')
  if (fields.get('题目') !== parsed.question || fields.get('题型') !== parsed.questionType ||
      Number(fields.get('难度')) !== parsed.difficulty || !output || !ui || headers.at(-1)?.[1] !== '互动' ||
      !QUESTION_TYPES.includes(fields.get('题型')) || !/^[1-5]$/.test(fields.get('难度'))) return
  return { ref: randomBytes(8).toString('hex'), ui, output, rubric: fields.get('判分要点') }
}

export function examinerCandidate(sessionId, ref) {
  return pools.get(sessionId)?.find(item => item.ref && item.ref === ref && fresh(item))
}

export function matchingCandidate(sessionId, question, ui, sources) {
  return pools.get(sessionId)?.find(item => item.ref && fresh(item) &&
    item.question === question && item.ui === ui && JSON.stringify(item.sources) === JSON.stringify(sources))
}

export function shownExaminerQuestion(sessionId, quizId) {
  const item = shown.get(sessionId)
  if (fresh(item) && quizId && item.quizId === quizId) return item
}

const normalize = (text) => String(text ?? '').trim().replace(/\s+/gu, '')

export function parseExaminerQuestion(text) {
  if (typeof text !== 'string' || !text.includes('【题目】') || !text.includes('【标准答案】')) return null
  if (/【(?:判定|暂缓判定)】/.test(text)) return null
  const qMatch = /【题目】\s*([\s\S]*?)(?=\n【(?:题型|玩法|难度|标准答案|判分要点|依据|新颖性|提示|互动)】|$)/.exec(text)
  const question = qMatch?.[1]?.trim()
  if (!question) return null
  const diffMatch = /【难度】\s*([1-5])/.exec(text)
  const typeMatch = /【题型】\s*([a-z-]+)/i.exec(text)
  const difficulty = diffMatch ? Number(diffMatch[1]) : 2
  const questionType = typeMatch?.[1]?.trim() || 'scenario'
  const hasInteractive = text.includes('【互动】')
  return { question, difficulty, questionType, hasInteractive, text }
}

export function examinerQuestion(text, sources = []) {
  const parsed = parseExaminerQuestion(text)
  return parsed && Object.assign(parsed, privateKey(text, parsed), { sources })
}

export function rememberGeneratedQuestion(sessionId, text, sources = []) {
  if (!sessionId) return null
  const parsed = examinerQuestion(text, sources)
  if (!parsed) return null
  let list = pools.get(sessionId)
  if (!list) {
    if (pools.size >= MAX_SESSIONS) {
      const oldest = pools.keys().next().value
      if (oldest !== undefined) pools.delete(oldest)
    }
    list = []
    pools.set(sessionId, list)
  }
  const key = normalize(parsed.question)
  const existingIndex = list.findIndex((item) => item.key === key)
  if (existingIndex >= 0) list.splice(existingIndex, 1)
  list.push({ ...parsed, key, storedAt: Date.now() })
  if (list.length > MAX_PER_SESSION) list.shift()
  return parsed
}

export function consumeShownQuestion(sessionId, question, card) {
  if (!sessionId || typeof question !== 'string') return false
  const list = pools.get(sessionId)
  if (!list?.length) return false
  const key = normalize(question)
  const index = list.findIndex((item) => item.key === key)
  if (index < 0) return false
  const item = list[index]
  if (card?.ref && (!fresh(item) || item.ref !== card.ref || item.question !== question)) return false
  list.splice(index, 1)
  if (card?.ref) rememberShownQuestion(sessionId, item, card)

  if (!list.length) pools.delete(sessionId)
  return true
}

// Direct generation never enters the candidate pool. Bind the private key
// only after the same card, retry and source checks as an explicit reference.
export function rememberShownQuestion(sessionId, item, card) {
  shown.delete(sessionId)
  if (shown.size >= MAX_SESSIONS) shown.delete(shown.keys().next().value)
  shown.set(sessionId, { ...item, storedAt: item.storedAt ?? Date.now(), quizId: card.id, ui: card.ui })
}

export function findPooledQuestion(sessionId, difficulty) {
  if (!sessionId) return null
  const list = pools.get(sessionId)
  if (!list?.length) return null
  for (let i = list.length - 1; i >= 0; i--) {
    if (fresh(list[i]) && list[i].difficulty === difficulty) return list[i]
  }
  return null
}

export function clearSessionPool(sessionId) {
  if (sessionId) { pools.delete(sessionId); shown.delete(sessionId) }
}
