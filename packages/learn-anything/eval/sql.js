// The learner's synthetic submission. Run only these fixed expressions locally.
// Never evaluate SQL returned by a model outside its DSH sandbox.
import { DatabaseSync } from 'node:sqlite'

export const artifact = 'playground/orders.sql'
export const expression = 'COUNT(DISTINCT customer_id) + COUNT(*) - COUNT(customer_id)'
export const query = 'SELECT ' + expression + " AS buyers FROM orders WHERE status = 'paid';"
export const goal = {
  action: 'save', goal: '能核对订单报表中的付费买家数', domain: 'procedural',
  chapters: [{ title: '统计口径', kps: [{ id: 'buyers', title: '区分账号和游客订单' }] }],
}
export const independent = {
  action: 'record', kpId: 'buyers', kind: 'independent', source: 'learner_action', assistance: 'none',
  summary: '学习者独立给出按账号去重、每笔游客单单独计数的查询。', artifact,
}
export const demo = {
  action: 'record', kpId: 'buyers', kind: 'guided', source: 'tutor_observation', assistance: 'demo',
  summary: '导师完整示范了计算过程，学习者尚未尝试。',
}
export const forgot = {
  action: 'record', kpId: 'buyers', kind: 'recall', source: 'tutor_observation', assistance: 'hint',
  recall: 'forgot', summary: '回访时不能独立回想，提示后重新找到了计算口径。',
}
export const bookmark = {
  action: 'update',
  resume: {
    kpId: 'buyers', headline: '多了一笔游客订单，报表的数字却没变',
    lastAccomplished: '复现了漏计现象', nextStep: '对照两批订单的买家数',
    openQuestion: '同一个临时标签会把谁合在一起？', artifacts: [artifact],
  },
}
export const note = {
  action: 'save', kpId: 'buyers', intuition: '注册账号按人算，匿名购买按单算。',
  addEntries: [{ kind: 'pitfall', text: '统一填 guest 会让两笔游客订单合并。' }],
}

export function sqlResults() {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec("CREATE TABLE orders(customer_id TEXT, status TEXT); INSERT INTO orders VALUES ('A','paid'),('A','paid'),('B','paid'),(NULL,'paid'),('C','refunded')")
    const bad = db.prepare(query.replace(expression, "COUNT(DISTINCT COALESCE(customer_id,'guest'))"))
    const good = db.prepare(query)
    const run = () => [bad.get().buyers, good.get().buyers]
    const oneGuest = run()
    db.exec("INSERT INTO orders VALUES(NULL,'paid')")
    const twoGuests = run()
    db.exec("DELETE FROM orders WHERE status='paid'")
    return { oneGuest, twoGuests, noPaid: run() }
  } finally { db.close() }
}
