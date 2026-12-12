// The optional learner-facing explanation is separate from the examiner's
// grading rationale, examples and answer key. Drop malformed annotations
// without rejecting an otherwise valid grade.
const plain = text => typeof text === 'string' && text.trim() && text.length <= 160 &&
  !/[\p{Cc}\p{Cf}\u2028\u2029]|【|】|<[/!a-z]|https?:|learn-card:|\]\s*[(\[]|^\s*[#>]|^\s*[-*+]\s/iu.test(text)
const compact = text => text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu, '')

export function publicCorrection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { rule, counterexample } = value
  if (!plain(rule) || !plain(counterexample)) return
  const a = compact(rule), b = compact(counterexample)
  if (!a || !b || a === b) return
  return { rule: rule.trim(), counterexample: counterexample.trim() }
}

export function examinerCorrection(grade, reference) {
  if (grade.verdict !== 'wrong' && grade.verdict !== 'partial') return
  const pair = publicCorrection(grade.correction)
  if (!pair) return
  const privateFields = [grade.output, grade.feedback, typeof reference === 'string' ? reference : reference?.answer]
  for (const field of privateFields) {
    if (typeof field !== 'string') continue
    const hidden = compact(field)
    if (hidden && Object.values(pair).some(s => compact(s).includes(hidden))) return
  }
  return pair
}
