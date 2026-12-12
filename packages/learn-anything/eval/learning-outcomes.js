import { readFileSync, statSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { clean, QUESTION_TYPES, verified } from '../src/host/mastery.js'

const WEEK = 7 * 24 * 60 * 60 * 1000
const nonempty = (s) => typeof s === 'string' && s.trim() !== ''
const ratio = (n, d) => d ? n / d : null
const independent = (v) => v.hintsUsed === 0 && v.confidence !== 'guess'

// Reject ambiguous local dates, missing times and silently normalised dates (e.g. Feb 30).
function timestamp(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u.test(s)) return NaN
  const ms = Date.parse(s)
  return Number.isFinite(ms) && new Date(s.slice(0, 10)).toISOString().startsWith(s.slice(0, 10)) ? ms : NaN
}

function passRate(rows) {
  const passed = rows.filter(clean).length
  return { passed, denominator: rows.length, rate: ratio(passed, rows.length) }
}

/**
 * One target = stable anonymous scope (learner + workspace + course), kpId and modelId.
 * Omitting scope assumes a single learner/course. Keep a stable questionHash or substitute
 * a stable pseudonym in question. Neither answers nor feedback are needed.
 * First means first observed in the supplied history. Evidence checks validate the host
 * record shape, not its authenticity. These are descriptive rates, not causal effects.
 */
export function learningOutcomes(records, { asOf } = {}) {
  const cutoff = asOf === undefined ? Infinity : timestamp(asOf)
  if (!Array.isArray(records) || Number.isNaN(cutoff)) throw new TypeError('Expected verifications and an optional ISO timestamp')
  const excluded = { unverified: 0, invalidTime: 0, afterCutoff: 0, otherOrIncomplete: 0, duplicate: 0, notNovel: 0 }
  const candidates = []
  for (const v of records) {
    if (!v || !verified(v)) { excluded.unverified++; continue }
    const at = timestamp(v.at)
    if (!Number.isFinite(at)) { excluded.invalidTime++; continue }
    if (at > cutoff) { excluded.afterCutoff++; continue }
    const question = v.questionHash ?? v.question
    if ((v.scope !== undefined && !nonempty(v.scope)) || !nonempty(v.kpId) || !nonempty(v.modelId) ||
        !nonempty(question) || v.factId != null || !QUESTION_TYPES.includes(v.questionType) || v.questionType === 'recall' ||
        !['correct', 'partial', 'wrong'].includes(v.verdict) || !Number.isInteger(v.hintsUsed) || v.hintsUsed < 0 ||
        ![undefined, 'sure', 'unsure', 'guess'].includes(v.confidence) || typeof v.novel !== 'boolean') {
      excluded.otherOrIncomplete++
      continue
    }
    candidates.push({ v, at, question: question.replace(/\s+/gu, '') })
  }

  const targets = new Map(), seen = new Set()
  let latest = -Infinity
  for (const { v, at, question } of candidates.sort((a, b) => a.at - b.at)) {
    const keys = [
      JSON.stringify([v.scope, 'answer', v.evidence.sessionId, v.evidence.messageSeq]),
      JSON.stringify([v.scope, 'question', question]),
    ]
    if (nonempty(v.id)) keys.push(JSON.stringify([v.scope, 'record', v.id]))
    if (keys.some((key) => seen.has(key))) { excluded.duplicate++; continue }
    for (const key of keys) seen.add(key)
    latest = at
    if (!v.novel) { excluded.notNovel++; continue }

    const key = JSON.stringify([v.scope, v.kpId, v.modelId])
    if (v.questionType === 'transfer' && !targets.has(key)) targets.set(key, { first: v })
    const target = targets.get(key)
    if (!target || !independent(v)) continue
    if (!target.initial && v.questionType === 'transfer') {
      target.initial = v
      target.due = at + WEEK
    } else if (target.initial && at >= target.due) {
      // A later success must never replace an earlier qualifying failed retest.
      target.retest ??= v
    }
  }

  const all = [...targets.values()]
  const assistedOrGuessed = all.filter((t) => !independent(t.first)).length
  const first = passRate(all.map((t) => t.first))
  const initial = all.filter((t) => t.initial)
  const due = initial.filter((t) => t.due <= (asOf === undefined ? latest : cutoff))
  const observed = due.filter((t) => t.retest)
  return {
    records: records.length, excluded,
    firstTransfer: { ...first, assistedOrGuessed, independentFailures: all.length - assistedOrGuessed - first.passed },
    firstIndependentTransfer: passRate(initial.map((t) => t.initial)),
    delayedRetest: {
      days: 7, eligible: due.length, notYetDue: initial.length - due.length, missing: due.length - observed.length,
      coverage: ratio(observed.length, due.length),
      ...passRate(observed.map((t) => t.retest)),
      afterInitialPass: passRate(observed.filter((t) => clean(t.initial)).map((t) => t.retest)),
    },
  }
}

function demo() {
  return ['wrong', 'correct', 'correct'].map((verdict, i) => ({
    kpId: 'demo', modelId: i === 1 ? 'b' : 'a', questionHash: String(i),
    at: '2026-01-0' + [1, 2, 8][i] + 'T00:00:00Z', questionType: i === 2 ? 'scenario' : 'transfer',
    verdict, hintsUsed: 0, novel: true,
    evidence: { version: 1, sessionId: 'demo', questionSeq: 2 * i, messageSeq: 2 * i + 1, examinerDigest: 'a'.repeat(64) },
  }))
}

function readExport(path) {
  if (!/\.jsonl?$/u.test(path) || !statSync(path).isFile()) throw new TypeError('Expected a JSON or JSONL file')
  const text = readFileSync(path, 'utf8')
  if (path.endsWith('.jsonl')) return text.split(/\r?\n/u).filter(nonempty).map((line) => JSON.parse(line))
  const data = JSON.parse(text)
  return Array.isArray(data) ? data : data.verifications
}

const usage = 'node eval/learning-outcomes.js [redacted.json|redacted.jsonl] [--as-of ISO_TIMESTAMP]'
if (import.meta.main) {
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true,
      options: { 'as-of': { type: 'string' }, help: { type: 'boolean' } } })
    if (positionals.length > 1) throw new TypeError('Too many paths')
    if (values.help) {
      console.log(usage + '\n无路径仅演示合成数据。只使用脱敏验证记录，按 scope、kpId、modelId 区分目标，保留稳定题目标识 questionHash 或 question。')
      console.log('首次新迁移题含提示或猜测的机会。首次独立迁移限无提示且未标为猜测。复测取后者满 168 小时后的首次独立新知识题。')
      console.log('截止时间默认为最后有效记录，可指定含时区的 ISO 时间。缺测不计入复测分母，空分母为 null。仅描述样本，无法验证导出真实性或推断因果。')
    } else {
      const [path] = positionals
      const report = learningOutcomes(path === undefined ? demo() : readExport(path), { asOf: values['as-of'] })
      console.log(JSON.stringify({ source: path === undefined ? 'synthetic' : 'offline', ...report }, null, 2))
    }
  } catch {
    // Parser and filesystem errors may contain private data or paths.
    console.error('请检查脱敏 JSON/JSONL 文件、参数与截止时间。\n' + usage)
    process.exitCode = 1
  }
}
