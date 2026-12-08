/**
 * In-memory per-session candidate pool for prefetched examiner questions.
 * Keeps unused pre-generated questions available if difficulty shifts temporarily,
 * avoiding redundant examiner round trips when the staircase returns to that level.
 */

const MAX_PER_SESSION = 6
const MAX_SESSIONS = 50
const pools = new Map()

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

export function rememberGeneratedQuestion(sessionId, text) {
  if (!sessionId) return null
  const parsed = parseExaminerQuestion(text)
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

export function consumeShownQuestion(sessionId, question) {
  if (!sessionId || typeof question !== 'string') return false
  const list = pools.get(sessionId)
  if (!list?.length) return false
  const key = normalize(question)
  const index = list.findIndex((item) => item.key === key)
  if (index < 0) return false
  list.splice(index, 1)
  if (!list.length) pools.delete(sessionId)
  return true
}

export function findPooledQuestion(sessionId, difficulty) {
  if (!sessionId) return null
  const list = pools.get(sessionId)
  if (!list?.length) return null
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].difficulty === difficulty) return list[i]
  }
  return null
}

export function clearSessionPool(sessionId) {
  if (sessionId) pools.delete(sessionId)
}
