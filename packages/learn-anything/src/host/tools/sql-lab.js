// This exercise has no learner-store or filesystem dependency. Results are
// observations on synthetic orders, never verification or scheduling input.
import { runSqlLab } from '../sql-lab.js'
import { SQL_SAMPLES } from '../../quiz/sql-lab.js'
import { marker, withCardReference } from '../render.js'
import { textOf } from '../assessment.js'

const tasks = Object.keys(SQL_SAMPLES)
const questions = {
  customers: '有几位不同的顾客付过款？',
  orders: '有几笔已付款的订单？游客付款时 customer_id 为 NULL，也要计入订单。',
}
const syntax = '仅支持对 orders 做一次 COUNT，可用 DISTINCT 和 WHERE status = \'paid\' 或 \'cancelled\'。'

function latestQuery(session) {
  if (typeof session?.eventAt !== 'function') return
  for (let i = session.seq - 1; i >= 0; i--) {
    const event = session.eventAt(i)
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') continue
    const text = textOf(event.data.content).trimStart()
    if (text.startsWith('【SQL 练习】')) {
      const submitted = /^【SQL 练习】\r?\n([\s\S]+)$/u.exec(text)?.[1]
      if (!submitted) return
      // Earlier cards had only the paying-customer task.
      if (!submitted.startsWith('任务：')) return { task: 'customers', sql: submitted }
      const [, task, sql] = /^任务：([^\r\n]+)\r?\n([\s\S]+)$/u.exec(submitted) ?? []
      return tasks.includes(task) ? { task, sql } : undefined
    }
    if (/^select\b/i.test(text)) return { sql: text }
    // One unambiguous fenced submission. Never stitch fragments or borrow
    // an older query when the most recent message contains no work.
    if (!text.startsWith('【') && text.split('```').length === 3) {
      return { sql: /(?:^|\n)```sql[ \t]*\r?\n([\s\S]+?)\r?\n```(?:\s|$)/iu.exec(text)?.[1] }
    }
    return
  }
}

export const sqlLabTool = {
  name: 'sql_lab',
  readOnly: true,
  description: 'Practice only. Count paying customers or paid orders on synthetic data in SQLite. Open the editor or check the latest learner SELECT (plain SQL, one sql fence, or 【SQL 练习】). No course, external data or grading.',
  parameters: {
    action: { type: 'string', enum: ['open', 'check'], required: true, description: 'open 展示练习。check 仅核验最近一条本人 SQL，不能代传查询。' },
    task: { type: 'string', enum: tasks, description: 'customers 数付费顾客（默认），orders 数已付订单（含游客）。检查卡片提交时省略，沿用提交中的任务。' },
  },
  async execute({ action, task: requested }, exec) {
    if (!['open', 'check'].includes(action)) throw new Error('Choose open or check for the SQL exercise')
    if (requested !== undefined && !tasks.includes(requested)) throw new Error('Choose customers or orders for the SQL exercise')
    const submission = action === 'check' ? latestQuery(exec?.agent?.session) : undefined
    const task = submission?.task ?? requested ?? 'customers'
    const view = { view: 'sql-lab', task, rows: SQL_SAMPLES[task] }
    let finding = '尚未执行。'
    if (action === 'check') {
      const query = submission?.sql
      if (!query) finding = '未找到本轮用户提交的单条 SQL，未执行。'
      else if (requested && requested !== task) finding = '任务与本轮提交不一致，未执行。请省略 task 重新核验。'
      else {
        exec.signal?.throwIfAborted()
        try {
          const result = await runSqlLab(query, task)
          view.sql = query
          view.result = result
          delete view.rows
          finding = result.passed
            ? 'SQLite 实际运行，5 组合成样例均符合目标。仅覆盖这些输入。'
            : 'SQLite 实际运行。只对照卡片中这一组数据，查询返回 ' + result.example.actual + '，目标值为 ' + result.example.expected + '。'
        } catch (error) {
          finding = error.code === 'SQL_LAB_UNSUPPORTED' || error.code === 'SQL_LAB_LIMIT'
            ? '未执行。请核对语法及 512 字符限制。' : '当前无法完成实验，请稍后再试。'
        }
        exec.signal?.throwIfAborted()
      }
      if (!view.result) view.unavailable = true
    }
    return withCardReference(['orders(order_id, customer_id, status) 中' + questions[task] + 'paid 为已付款，cancelled 为已取消。', syntax, finding,
      '仅作理解练习，不写成绩，不推断掌握。请在最终回答中展示实验卡，不要重抄数据。'].join('\n') + marker(view), exec?.callId)
  },
}
