import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'
import { runSqlLab, SQL_SAMPLE } from '../src/host/sql-lab.js'

const correct = "SELECT COUNT(DISTINCT customer_id) FROM orders WHERE status = 'paid'"

test('the public sample has no answer and the full query passes all five independent scenarios', async () => {
  assert.deepEqual(SQL_SAMPLE, [
    { order_id: 1, customer_id: '小夏', status: 'paid' },
    { order_id: 2, customer_id: '小陈', status: 'paid' },
    { order_id: 3, customer_id: '小夏', status: 'paid' },
    { order_id: 4, customer_id: '小林', status: 'cancelled' },
  ])
  assert.throws(() => { SQL_SAMPLE[0].status = 'cancelled' }, TypeError)
  for (const sql of [
    correct,
    "  select count( Distinct O.customer_ID ) as 付费人数\n from orders AS o where o.STATUS='paid'; ",
    "SeLeCt count(DISTINCT orders.customer_id) total FROM orders WHERE orders.status = 'paid'",
    "select COUNT(distinct u.customer_id) from orders u where status='paid'",
    correct.padEnd(512),
  ]) {
    assert.deepEqual(await runSqlLab(sql), {
      passed: true, checked: 5, example: { scenario: 'both', rows: SQL_SAMPLE, actual: 2, expected: 2 },
    })
  }
})

test('the first differing row set distinguishes duplicate orders from unpaid customers', async () => {
  for (const field of ['*', 'customer_id', 'order_id', 'distinct order_id', 'status']) {
    const result = await runSqlLab("SELECT count(" + field + ") FROM orders WHERE status='paid'")
    assert.deepEqual(result, {
      passed: false, checked: 2,
      example: { scenario: 'repeat', rows: SQL_SAMPLE.slice(0, 3), actual: 3, expected: 2 },
    })
  }
  const unpaid = await runSqlLab('SELECT COUNT(DISTINCT customer_id) FROM orders')
  assert.deepEqual(unpaid, {
    passed: false, checked: 3, example: {
      scenario: 'cancel', actual: 3, expected: 2,
      rows: [...SQL_SAMPLE.slice(0, 2), { order_id: 3, customer_id: '小林', status: 'cancelled' }],
    },
  })
  for (const [query, actual] of [["COUNT(*) FROM orders WHERE status='cancelled'", 0], ['count(distinct status) FROM orders', 1]]) {
    assert.deepEqual(await runSqlLab('SELECT ' + query), {
      passed: false, checked: 1,
      example: { scenario: 'base', rows: SQL_SAMPLE.slice(0, 2), actual, expected: 2 },
    })
  }
})

test('unsupported input never reaches SQLite and cannot turn into an incorrect grade', async (t) => {
  const prepare = t.mock.method(DatabaseSync.prototype, 'prepare')
  const sql = 'select count(*) from orders'
  for (const input of [
    null, 0, {}, '', ' \n', sql + ';;', sql + ' order by 1', sql + ' union ' + sql,
    sql + ' drop', sql + '; DELETE FROM orders', sql + ' -- comment', sql + ' /* comment */',
    sql + ' where status = ?', sql + ' where customer_id = 1', correct + ' OR 1=1',
    sql + " where status = 'PAID'", sql + " where status = 'unpaid'", sql + '\0',
    'SELECT COUNT(DISTINCT *) FROM orders', 'SELECT COUNT(DISTINCTcustomer_id) FROM orders',
    'SELECT COUNT(o.customer_id) FROM orders x', 'SELECT COUNT(*) FROM orders WHERE z.status = \'paid\'',
    'SELECT COUNT(*) FROM sqlite_master', 'SELECT COUNT(1) FROM orders', 'SELECT * FROM orders',
    'SELECT COUNT(upper(customer_id)) FROM orders', 'SELECT COUNT(*), count(*) FROM orders',
    'WITH data AS (SELECT 1) ' + sql, 'PRAGMA database_list', "ATTACH 'private.db' AS other",
  ]) await assert.rejects(runSqlLab(input), { code: 'SQL_LAB_UNSUPPORTED' })
  await assert.rejects(runSqlLab(correct.padEnd(513)), { code: 'SQL_LAB_LIMIT' })
  assert.equal(prepare.mock.callCount(), 0)
})

test('SQLite receives only bounded aggregates and synthetic bound values in a read-only memory database', async (t) => {
  const prepare = DatabaseSync.prototype.prepare
  const seen = []
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
    assert.equal(this.location(), null)
    assert.equal(prepare.call(this, 'PRAGMA query_only').get().query_only, 1)
    assert.equal(prepare.call(this, 'PRAGMA temp_store').get().temp_store, 2)
    assert.doesNotMatch(sql, /personal_alias|'paid'|小夏/)
    const query = prepare.call(this, sql)
    return { get(...bindings) {
      const result = query.get(...bindings)
      seen.push([bindings.length, result.actual])
      return result
    } }
  })
  await runSqlLab(correct.replace('FROM', 'AS personal_alias FROM'))
  assert.deepEqual(seen, [[7, 2], [10, 2], [10, 2], [13, 2], [10, 3]])
})

test('runtime failures and timeout close the isolated database and expose no raw error', async (t) => {
  const close = t.mock.method(DatabaseSync.prototype, 'close')
  const failure = t.mock.method(DatabaseSync.prototype, 'prepare', () => { throw new Error('private detail') })
  await assert.rejects(runSqlLab(correct), (e) => e.code === 'SQL_LAB_UNAVAILABLE' && !e.message.includes('private detail'))
  failure.mock.restore()
  const clock = t.mock.method(performance, 'now', () => 101)
  clock.mock.mockImplementationOnce(() => 0)
  await assert.rejects(runSqlLab(correct), { code: 'SQL_LAB_TIMEOUT' })
  assert.equal(close.mock.callCount(), 2)
})
