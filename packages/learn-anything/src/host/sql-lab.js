// Count paying customers or paid orders, changing one fact at a time.
import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'
import { sqlSample, SQL_SAMPLES } from '../quiz/sql-lab.js'

const MAX_LENGTH = 512
const TIME_BUDGET_MS = 100
export const SQL_SAMPLE = SQL_SAMPLES.customers
const base = ['base', sqlSample()]
const repeat = ['repeat', sqlSample(['小夏', 'paid'])]
const cancel = ['cancel', sqlSample(['小林', 'cancelled'])]
const cases = {
  customers: [base, repeat, cancel, ['both', SQL_SAMPLE], ['new', sqlSample(['小林', 'paid'])]],
  orders: [base, repeat, ['guest', sqlSample([null, 'paid'])], cancel, ['mixed', SQL_SAMPLES.orders]],
}

const failure = (code, message) => Object.assign(new Error(message), { code })
const unsupported = () => failure('SQL_LAB_UNSUPPORTED', "未执行。仅支持从 orders 做一次 COUNT 统计，可用 WHERE status = 'paid' 或 'cancelled' 过滤。")
// The subset has no quoted identifiers. Reject reserved words here because
// aliases are discarded before SQLite gets to check their spelling.
const keywords = new Set((
  'abort action add after all alter analyze and as asc attach autoincrement before begin between by cascade case cast check collate column commit conflict constraint create cross current current_date current_time current_timestamp ' +
  'database default deferrable deferred delete desc detach distinct do drop each else end escape except exclude exclusive exists explain fail filter first following for foreign from full generated glob group groups having if ignore immediate in index indexed initially inner insert instead intersect into is isnull ' +
  'join key last left like limit match natural no not nothing notnull null nulls of offset on or order others outer over partition plan pragma preceding primary query raise range recursive references regexp reindex release rename replace restrict returning right rollback row rows savepoint select set ' +
  'table temp temporary then ties to transaction trigger unbounded union unique update using vacuum values view virtual when where window with without'
).split(' '))

// Consume the whole input. Every non-space character is a token or part of
// one, so unsupported syntax cannot disappear during tokenization. Aliases
// only resolve column references and never enter the executed statement.
function parseCount(sql) {
  if (typeof sql !== 'string') throw unsupported()
  if (sql.length > MAX_LENGTH) throw failure('SQL_LAB_LIMIT', '未执行。请将查询缩短至 512 个字符以内。')
  const tokens = sql.match(/[\p{L}_][\p{L}\p{N}_]*|'paid'|'cancelled'|[^ \t\r\n\f]/gu) ?? []
  let index = 0
  const peek = () => tokens[index]?.toLowerCase()
  const take = (word) => {
    if (peek() !== word) return false
    index++
    return true
  }
  const expect = (word) => { if (!take(word)) throw unsupported() }
  const alias = (next) => {
    if (!take('as') && [next, ';', undefined].includes(peek())) return
    const name = peek()
    if (!name || !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) || keywords.has(name)) throw unsupported()
    index++
    return name
  }
  const qualifiers = []
  const column = () => {
    if (tokens[index + 1] === '.') {
      qualifiers.push(peek())
      index += 2
    }
    const name = ['customer_id', 'order_id', 'status'].find(take)
    if (!name) throw unsupported()
    return name
  }

  expect('select')
  expect('count')
  expect('(')
  const distinct = take('distinct')
  const field = !distinct && take('*') ? '*' : column()
  expect(')')
  alias('from')
  expect('from')
  expect('orders')
  const table = alias('where') ?? 'orders'
  let status
  if (take('where')) {
    if (column() !== 'status') throw unsupported()
    expect('=')
    if (take("'paid'")) status = 'paid'
    else if (take("'cancelled'")) status = 'cancelled'
    else throw unsupported()
  }
  take(';')
  if (index !== tokens.length || qualifiers.some((name) => name !== table)) throw unsupported()
  return { field, distinct, status }
}

// Per call, the only variable SQL fragments are selected from fixed tokens
// above. Each read scans at most four synthetic rows and returns one number.
function check(db, { field, distinct, status }, task, deadline) {
  let example
  for (const [index, [scenario, rows]] of cases[task].entries()) {
    const paid = rows.filter((r) => r.status === 'paid')
    const expected = task === 'orders' ? paid.length : new Set(paid.map((r) => r.customer_id)).size
    const values = rows.map(() => '(?, ?, ?)').join(', ')
    const bindings = rows.flatMap((r) => [r.order_id, r.customer_id, r.status])
    if (status) bindings.push(status)
    const { actual } = db.prepare(
      'WITH orders(order_id, customer_id, status) AS (VALUES ' + values + ') ' +
      'SELECT COUNT(' + (distinct ? 'DISTINCT ' : '') + field + ') AS actual FROM orders' +
      (status ? ' WHERE status = ?' : '')
    ).get(...bindings)
    if (performance.now() >= deadline) throw failure('SQL_LAB_TIMEOUT', '实验超时。未完成核对，请稍后重试。')
    if (actual !== expected) return { passed: false, checked: index + 1, example: { scenario, rows, actual, expected } }
    if (rows === SQL_SAMPLES[task]) example = { scenario, rows, actual, expected }
  }
  return { passed: true, checked: cases[task].length, example }
}

export async function runSqlLab(sql, task = 'customers') {
  const deadline = performance.now() + TIME_BUDGET_MS
  if (typeof task !== 'string' || !Object.hasOwn(cases, task)) throw unsupported()
  const plan = parseCount(sql)
  try {
    const db = new DatabaseSync(':memory:', { readOnly: true, allowExtension: false })
    try {
      db.exec('PRAGMA temp_store = MEMORY; PRAGMA query_only = ON')
      return check(db, plan, task, deadline)
    } finally {
      db.close()
    }
  } catch (error) {
    if (error.code === 'SQL_LAB_TIMEOUT') throw error
    throw failure('SQL_LAB_UNAVAILABLE', '实验未完成。无法核对查询结果，请稍后重试。')
  }
}
