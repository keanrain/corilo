import * as react from 'react'
import { t, labels, useUiLocale } from './locale.js'
import { SQL_SAMPLES } from '../quiz/sql-lab.js'

const h = react.createElement
const cases = labels({
  base: '两位顾客各付一单',
  repeat: '小夏又付了一单',
  cancel: '小林下单后取消',
  both: '重复付款和取消同时发生',
  new: '小林也付了一单',
  guest: '一位游客付了一单',
  mixed: '游客付款和取消订单同时发生',
})

export function SqlLabCard({ view, useSession, useInput, inputActions }) {
  const sessionId = useSession?.((state) => state.sessionId)
  const empty = useInput?.((s) => s.phase === 'plain' && !s.draft.trim() && !s.attachmentIds.length)
  return h(Editor, { key: sessionId, view, sessionId, actions: empty && inputActions })
}

function Editor({ view, sessionId, actions }) {
  useUiLocale()
  const initial = view.task === 'orders' ? 'orders' : 'customers'
  const [task, choose] = react.useState(initial)
  const orders = task === 'orders'
  const [drafts, setDrafts] = react.useState({
    [initial]: { sql: view.sql, run: view.result, rows: view.rows ?? view.result?.example.rows,
      error: view.unavailable ? '未完成实验，请检查查询后再试。' : '' },
  })
  const { sql = '', run, rows = SQL_SAMPLES[task], error } = drafts[task] ?? {}
  const update = (patch) => setDrafts((all) => ({ ...all, [task]: { ...all[task], ...patch } }))
  const [busy, setBusy] = react.useState(false)
  const disabled = busy || !sessionId || !sql.trim()
  const sample = run?.example
  async function execute() {
    if (disabled) return
    setBusy(true)
    update({ run: null, error: '' })
    try {
      const response = await fetch('/api/learn-anything/sql-lab/run', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, sql, task }),
      })
      if (response.status === 400) return update({ error: '未执行。请检查表名、列名和 COUNT 写法。' })
      const data = await response.json()
      if (!response.ok || !data.ok) throw new Error()
      update({ rows: data.value.example.rows, run: data.value })
    } catch {
      update({ error: '未完成实验，请检查查询后再试。' })
    } finally { setBusy(false) }
  }
  return h('section', { className: 'la-card la-lab', 'aria-label': t('SQL 微实验') },
    h('p', { className: 'la-eyebrow' }, t('SQL 微实验'), ' · SQLite · ', t('只读样例')),
    h('div', { className: 'la-inline-cta' },
      h('h3', { className: 'la-title' }, orders ? t('有几笔已付款的订单？') : t('有几位不同的顾客付过款？')),
      h('button', { type: 'button', className: 'la-btn', disabled: busy, onClick: () => choose(orders ? 'customers' : 'orders') },
        orders ? t('改数顾客') : t('改数订单'))),
    h('p', { className: 'la-sub' }, t('订单表 orders，paid 表示已付款，cancelled 表示已取消。')),
    orders ? h('p', { className: 'la-sub' }, t('游客付款时 customer_id 为 NULL，也要计入订单。')) : null,
    h('table', null,
      h('thead', null, h('tr', null, ['order_id', 'customer_id', 'status'].map((key) => h('th', { key, scope: 'col' }, key)))),
      h('tbody', null, rows.map((row) => h('tr', { key: row.order_id },
        h('td', null, row.order_id), h('td', null, row.customer_id ?? 'NULL'), h('td', null, row.status))))),
    h('textarea', {
      rows: 3, className: 'la-export-box', value: sql, maxLength: 512, spellCheck: false, readOnly: busy,
      placeholder: 'SELECT … FROM orders', 'aria-label': t('你的 SQL'),
      onChange: (e) => update({ sql: e.target.value, run: null, error: '' }),
      onKeyDown: (e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey)) {
          e.preventDefault()
          e.stopPropagation()
          void execute()
        }
      },
    }),
    h('div', { className: 'la-inline-cta' },
      h('button', { type: 'button', className: 'la-action', disabled, onClick: execute }, busy ? t('运行中…') : t('运行查询')),
      run && (task !== initial || sql !== view.sql) && actions ? h('button', { type: 'button', className: 'la-btn', disabled, onClick: () => {
        actions.setDraft('【SQL 练习】\n任务：' + task + '\n' + sql)
        actions.submit()
      } }, t('发给导师')) : null),
    h('div', { role: 'status', 'aria-live': 'polite' },
      error ? h('p', { className: 'la-sub' }, t(error))
        : sample ? h('div', { className: 'la-retry-summary', 'data-pass': run.passed },
          h('strong', null, run.passed ? t('5 组样例均通过') : cases[sample.scenario]),
          h('p', { className: 'la-sub' }, orders
            ? t('查询返回 {actual} · 已付订单 {expected}', sample)
            : t('查询返回 {actual} · 付费人数 {expected}', sample))) : null),
    h('p', { className: 'la-sub' }, t('支持 COUNT、DISTINCT 和按状态过滤。运行不计分，发送后导师才能看到修改。')))
}
