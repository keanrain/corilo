// Read-only choices for the tutor. No question text, answer key or diagnostic
// notes belong in a recommendation. A completed retry never needs another turn.
import { verified } from './mastery.js'

const pending = (chain) => chain?.latest && verified(chain.latest) &&
  (chain.status === 'pending' || chain.status === 'assisted')
const cardKey = (record) => `${record.kpId}/${record.modelId ?? ''}`
const targetKey = (record) => `${cardKey(record)}/${record.factId ?? ''}`

// A duplicated historical row is still a single answer.
function sameAnswer(a, b) {
  return a.evidence.sessionId === b.evidence.sessionId && a.evidence.messageSeq === b.evidence.messageSeq
}

function suggestion(chain, repeated = false) {
  const { original, latest, highConfidence, status } = chain
  const assisted = status === 'assisted'
  const missed = latest.verdict !== 'correct'
  const transfer = latest.questionType === 'transfer' ||
    (verified(original) && original.questionType === 'transfer')
  const again = latest.verdict === 'wrong' && (repeated || (
    verified(original) && original.verdict === 'wrong' && !sameAnswer(original, latest)))
  const priority = highConfidence ? 3 : assisted || again ? 2 : transfer ? 1 : 0
  let reason = latest.verdict === 'partial' ? '上次只完成了一部分' : '上次未答对'
  if (assisted) reason = '上次借助提示答对'
  else if (!missed) reason = latest.confidence === 'guess' ? '上次自评为猜测' : '上次未确认新情境'
  else if (again) reason = '同一目标多次答错'
  else if (transfer) reason = '迁移题尚未独立通过'
  if (highConfidence) reason = '曾选「稳」却答错' + (assisted ? '，后来借助提示答对' : '')

  let step
  if (original.factId) step = '换个问法，先让学习者独立回忆这一项。'
  else if (missed && latest.attribution === 'missing-prereq') step = '若新题卡住，先核对用到的前一步。'
  else if (again) step = '只问关键一步，若仍卡住就用另一例示范。'
  else if (!missed || transfer) step = '改用一个陌生任务，让学习者独立选择方法。'
  else step = '用一对只差一个条件的新例子，请学习者判断结论是否改变。'
  return { priority, advice: reason + '。' + step }
}

export function practiceAdvice(chain) {
  return pending(chain) ? suggestion(chain).advice : ''
}

// With a due list, preserve FSRS order within each tier. With an explicit
// mistake selection, consider only those chains, already newest first.
export function nextPractice(chains, dueItems) {
  const order = dueItems && new Map(dueItems.map((item, i) => [cardKey(item), i]))
  const candidates = chains.filter((chain) => pending(chain) && (!order || order.has(cardKey(chain.original))))
  // Each fact has a separate recall target despite sharing a single FSRS card.
  const firstMiss = new Map()
  const repeated = new Set()
  for (const { latest } of candidates) {
    if (latest.verdict !== 'wrong') continue
    const key = targetKey(latest)
    if (!firstMiss.has(key)) firstMiss.set(key, latest)
    else if (!sameAnswer(firstMiss.get(key), latest)) repeated.add(key)
  }
  let best = null
  for (const chain of candidates) {
    const index = order?.get(cardKey(chain.original)) ?? 0
    const { priority, advice } = suggestion(chain, repeated.has(targetKey(chain.original)))
    if (priority === 0 && index > 0) continue
    if (!best || priority > best.priority || (priority === best.priority && index < best.index)) {
      best = { index, priority, chain, advice }
    }
  }
  if (best) return { item: dueItems?.[best.index], chain: best.chain, advice: best.advice }
  return dueItems?.length ? { item: dueItems[0] } : null
}
