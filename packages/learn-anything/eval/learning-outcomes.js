// Offline, independently audited, pseudonymous events only. Tool records alone
// cannot tell us if a learner was helped, returned voluntarily or saw a new task.
import { readFileSync, statSync } from 'node:fs'
import { parseArgs } from 'node:util'

const DAY = 86_400_000
const token = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,120}$/.test(value)
const ratio = (n, d) => d ? n / d : null
const mean = rows => ({ count: rows.length, mean: ratio(rows.reduce((n, x) => n + x, 0), rows.length) })
const rate = (count, denominator) => ({ count, denominator, rate: ratio(count, denominator) })

function timestamp(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(s)) return NaN
  const ms = Date.parse(s)
  return Number.isFinite(ms) && new Date(s.slice(0, 10)).toISOString().startsWith(s.slice(0, 10)) ? ms : NaN
}

function valid(row) {
  if (!token(row?.scope) || !token(row.id)) return false
  switch (row.type) {
    case 'start': return typeof row.useDecisions === 'boolean'
    case 'action': return Number.isSafeInteger(row.turn) && row.turn > 0
    case 'return': return typeof row.voluntary === 'boolean' && (row.resumedAt === undefined ||
      timestamp(row.resumedAt) >= timestamp(row.at))
    case 'attempt': return token(row.kpId) && token(row.taskId) &&
      ['guided', 'independent', 'transfer', 'recall', 'unrecorded'].includes(row.loggedKind) &&
      ['assisted', 'passed', 'novel', 'transfer'].every(k => typeof row[k] === 'boolean')
    default: return false
  }
}

function aggregate(scopes, cutoff) {
  const actions = [], resume = [], assisted = [], targets = []
  let eligible = 0, voluntary = 0
  for (const { at, rows } of scopes) {
    const first = rows.find(r => r.type === 'action')
    if (first) actions.push(first.turn)
    // Only enroll a scope in the rate after its entire day-2 window has elapsed.
    if (at + 2 * DAY <= cutoff) {
      eligible++
      const visits = rows.filter(r => r.type === 'return' && r.ms >= at + DAY && r.ms < at + 2 * DAY)
      if (visits.some(r => r.voluntary)) voluntary++
      const end = timestamp(visits[0]?.resumedAt)
      if (end <= cutoff) resume.push((end - visits[0].ms) / 1000)
    }
    const points = new Map()
    for (const r of rows) {
      if (r.type !== 'attempt') continue
      if (r.assisted && r.passed) assisted.push(r)
      if (!points.has(r.kpId)) points.set(r.kpId, { seen: new Set() })
      const point = points.get(r.kpId)
      const unseen = !point.seen.has(r.taskId)
      point.seen.add(r.taskId)
      if (!unseen || !r.novel || !r.transfer) continue
      if (point.due === undefined) {
        if (!r.assisted) {
          point.due = r.ms + 7 * DAY
          targets.push(point)
        }
      } else if (r.ms >= point.due) {
        // The first fresh task counts. A hint, failure or later retry cannot turn
        // that first opportunity into an independent success.
        point.retest ??= r
      }
    }
  }
  const due = targets.filter(p => p.due <= cutoff)
  const observed = due.filter(p => p.retest)
  return {
    scopes: scopes.length,
    firstActionTurns: mean(actions),
    assistedMisclassified: rate(assisted.filter(r => ['independent', 'transfer'].includes(r.loggedKind)).length, assisted.length),
    delayedTransfer: {
      hours: 168, eligible: due.length, notYetDue: targets.length - due.length,
      missing: due.length - observed.length, coverage: ratio(observed.length, due.length),
      ...rate(observed.filter(({ retest: r }) => r.passed && !r.assisted).length, observed.length),
    },
    nextDayResumeSeconds: mean(resume),
    voluntaryNextDay: rate(voluntary, eligible),
  }
}

export function learningOutcomes(records, { asOf } = {}) {
  const cutoff = asOf === undefined ? Infinity : timestamp(asOf)
  if (!Array.isArray(records) || Number.isNaN(cutoff)) throw new TypeError('Expected audited events and optional ISO cutoff')
  const excluded = { invalid: 0, duplicate: 0, afterCutoff: 0, noStart: 0 }
  const events = []
  for (const row of records) {
    const ms = timestamp(row?.at)
    if (!Number.isFinite(ms) || !valid(row)) excluded.invalid++
    else if (ms > cutoff) excluded.afterCutoff++
    else events.push({ ...row, ms })
  }
  const scopes = new Map()
  let latest = -Infinity
  for (const row of events.sort((a, b) => a.ms - b.ms || Number(b.type === 'start') - Number(a.type === 'start'))) {
    const scope = scopes.get(row.scope)
    if (row.type === 'start' && !scope) {
      scopes.set(row.scope, { at: row.ms, useDecisions: row.useDecisions, ids: new Set([row.id]), rows: [] })
    } else if (!scope) {
      excluded.noStart++
      continue
    } else if (scope.ids.has(row.id) || row.type === 'start') {
      excluded.duplicate++
      continue
    } else {
      scope.ids.add(row.id)
      scope.rows.push(row)
    }
    latest = row.ms
  }
  const all = [...scopes.values()]
  const report = items => aggregate(items, asOf === undefined ? latest : cutoff)
  return {
    records: records.length, excluded, overall: report(all),
    byUseDecisions: { false: report(all.filter(s => !s.useDecisions)), true: report(all.filter(s => s.useDecisions)) },
  }
}

function demo() {
  const example = { scope: 'demo', at: '2026-01-01T00:00:00Z' }
  const task = { ...example, type: 'attempt', kpId: 'k', assisted: false, passed: true, novel: true, transfer: true, loggedKind: 'transfer' }
  return [
    { ...example, id: 's', type: 'start', useDecisions: false },
    { ...example, id: 'a', type: 'action', turn: 2 },
    { ...task, id: '1', taskId: 't1' },
    { ...task, id: '2', taskId: 't2', assisted: true, loggedKind: 'guided' },
    { ...example, id: 'v', type: 'return', at: '2026-01-02T01:00:00Z', voluntary: true, resumedAt: '2026-01-02T01:01:20Z' },
    { ...task, id: '3', taskId: 't3', at: '2026-01-08T00:00:00Z' },
  ]
}

function readExport(path) {
  if (!/\.jsonl?$/.test(path) || !statSync(path).isFile()) throw new TypeError('Expected JSON or JSONL')
  const data = readFileSync(path, 'utf8')
  return path.endsWith('.jsonl') ? data.split(/\r?\n/).filter(s => s.trim()).map(JSON.parse) : JSON.parse(data)
}

const usage = 'node eval/learning-outcomes.js [audit.json|audit.jsonl] [--as-of ISO_TIMESTAMP]'
if (import.meta.main) {
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true,
      options: { 'as-of': { type: 'string' }, help: { type: 'boolean' } } })
    if (positionals.length > 1) throw new TypeError('Too many paths')
    if (values.help) console.log(usage + '\n无路径时仅演示合成数据。输入为脱敏人工观察事件，格式见 eval/README.md。')
    else {
      const [path] = positionals
      const report = learningOutcomes(path ? readExport(path) : demo(), { asOf: values['as-of'] })
      console.log(JSON.stringify({ source: path ? 'offline-audit' : 'synthetic', ...report }, null, 2))
    }
  } catch {
    // Parser errors and paths can contain private data.
    console.error('请检查脱敏事件文件与截止时间。\n' + usage)
    process.exitCode = 1
  }
}
