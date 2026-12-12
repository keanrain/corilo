// This exercise has no learner-store or filesystem dependency. Results are
// observations on synthetic orders, never verification or scheduling input.
import { runSqlLab, SQL_SAMPLE } from '../sql-lab.js'
import { marker, withCardReference } from '../render.js'
import { textOf } from '../assessment.js'

const task = 'orders(order_id, customer_id, status) 中有几位不同的顾客付过款？paid 为已付款，cancelled 为已取消。'
const syntax = '仅支持对 orders 做一次 COUNT，可用 DISTINCT 和 WHERE status = \'paid\' 或 \'cancelled\'。'

function latestQuery(session) {
  if (typeof session?.eventAt !== 'function') return
  for (let i = session.seq - 1; i >= 0; i--) {
    const event = session.eventAt(i)
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') continue
    const text = textOf(event.data.content).trim()
    if (text.startsWith('【SQL 练习】\n')) return text.slice('【SQL 练习】\n'.length)
    if (/^select\b/i.test(text)) return text
    // One unambiguous fenced submission. Never stitch fragments or borrow
    // an older query when the most recent message contains no work.
    if (!text.startsWith('【') && text.split('```').length === 3) {
      return /(?:^|\n)```sql[ \t]*\r?\n([\s\S]+?)\r?\n```(?:\s|$)/iu.exec(text)?.[1]?.trim()
    }
    return
  }
}

export const sqlLabTool = {
  name: 'sql_lab',
  readOnly: true,
  description: 'Practice only. Count distinct paying customers on synthetic orders in SQLite. Open the editor or check the latest learner SELECT (plain SQL, one sql fence, or 【SQL 练习】). No course, external data or grading.',
  parameters: {
    action: { type: 'string', enum: ['open', 'check'], required: true, description: 'open 展示练习。check 仅核验最近一条本人 SQL，不能代传查询。' },
  },
  async execute({ action }, exec) {
    if (!['open', 'check'].includes(action)) throw new Error('Choose open or check for the SQL exercise')
    const view = { view: 'sql-lab', rows: SQL_SAMPLE }
    let finding = '尚未执行。'
    if (action === 'check') {
      const query = latestQuery(exec?.agent?.session)
      if (!query) finding = '未找到本轮用户提交的单条 SQL，未执行。'
      else {
        exec.signal?.throwIfAborted()
        try {
          const result = await runSqlLab(query)
          view.sql = query
          view.result = result
          delete view.rows
          finding = result.passed
            ? 'SQLite 实际运行，5 组合成样例均符合目标。仅覆盖这些输入。'
            : 'SQLite 实际运行。只对照卡片中这一组数据，查询返回 ' + result.example.actual + '，目标人数为 ' + result.example.expected + '。'
        } catch (error) {
          finding = error.code === 'SQL_LAB_UNSUPPORTED' || error.code === 'SQL_LAB_LIMIT'
            ? '未执行。请核对语法及 512 字符限制。' : '当前无法完成实验，请稍后再试。'
        }
        exec.signal?.throwIfAborted()
      }
      if (!view.result) view.unavailable = true
    }
    return withCardReference([task, syntax, finding,
      '仅作理解练习，不写成绩，不推断掌握。请在最终回答中展示实验卡，不要重抄数据。'].join('\n') + marker(view), exec?.callId)
  },
}
