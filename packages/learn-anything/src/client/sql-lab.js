import * as react from 'react'
import { t, labels, useUiLocale } from './locale.js'

const h = react.createElement
const cases = labels({
  base: '两位顾客各付一单',
  repeat: '小夏又付了一单',
  cancel: '小林下单后取消',
  both: '重复付款和取消同时发生',
  new: '小林也付了一单',
})

export function SqlLabCard({ view, useSession, useInput, inputActions }) {
  const sessionId = useSession?.((state) => state.sessionId)
  const empty = useInput?.((s) => s.phase === 'plain' && !s.draft.trim() && !s.attachmentIds.length)
  return h(Editor, { key: sessionId, view, sessionId, actions: empty && inputActions })
}

function Editor({ view, sessionId, actions }) {
  useUiLocale()
  const [sql, edit] = react.useState(view.sql ?? '')
  const [run, setRun] = react.useState(view.result)
  const [rows, setRows] = react.useState(view.rows ?? view.result?.example.rows ?? [])
  const [error, setError] = react.useState(view.unavailable ? '未完成实验，请检查查询后再试。' : '')
  const [busy, setBusy] = react.useState(false)
  const disabled = busy || !sessionId || !sql.trim()
  const sample = run?.example
  async function execute() {
    if (disabled) return
    setBusy(true)
    setRun(null)
    setError('')
    try {
      const response = await fetch('/api/learn-anything/sql-lab/run', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, sql }),
      })
      if (response.status === 400) return setError('未执行。请检查表名、列名和 COUNT 写法。')
      const data = await response.json()
      if (!response.ok || !data.ok) throw new Error()
      setRows(data.value.example.rows)
      setRun(data.value)
    } catch {
      setError('未完成实验，请检查查询后再试。')
    } finally { setBusy(false) }
  }
  return h('section', { className: 'la-card la-lab', 'aria-label': t('SQL 微实验') },
    h('p', { className: 'la-eyebrow' }, t('SQL 微实验'), ' · SQLite · ', t('只读样例')),
    h('h3', { className: 'la-title' }, t('有几位不同的顾客付过款？')),
    h('p', { className: 'la-sub' }, t('订单表 orders，paid 表示已付款，cancelled 表示已取消。')),
    h('table', null,
      h('thead', null, h('tr', null, ['order_id', 'customer_id', 'status'].map((key) => h('th', { key, scope: 'col' }, key)))),
      h('tbody', null, rows.map((row) => h('tr', { key: row.order_id },
        h('td', null, row.order_id), h('td', null, row.customer_id), h('td', null, row.status))))),
    h('textarea', {
      rows: 3, className: 'la-export-box', value: sql, maxLength: 512, spellCheck: false, readOnly: busy,
      placeholder: 'SELECT … FROM orders', 'aria-label': t('你的 SQL'),
      onChange: (e) => { edit(e.target.value); setRun(null); setError('') },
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
      run && sql !== view.sql && actions ? h('button', { type: 'button', className: 'la-btn', disabled, onClick: () => {
        actions.setDraft('【SQL 练习】\n' + sql)
        actions.submit()
      } }, t('发给导师')) : null),
    h('div', { role: 'status', 'aria-live': 'polite' },
      error ? h('p', { className: 'la-sub' }, t(error))
        : sample ? h('div', { className: 'la-retry-summary', 'data-pass': run.passed },
          h('strong', null, run.passed ? t('5 组样例均通过') : cases[sample.scenario]),
          h('p', { className: 'la-sub' }, t('查询返回 {actual} · 付费人数 {expected}', sample))) : null),
    h('p', { className: 'la-sub' }, t('支持 COUNT、DISTINCT 和按状态过滤。运行不计分，发送后导师才能看到修改。')))
}
