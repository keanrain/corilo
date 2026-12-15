// Replay five teaching aids through the real tutor in the existing disposable SQL course.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runProfile } from '../boot/profile.mjs'
import { simulate, compare } from '../boot/fixtures.mjs'

const work = process.argv[2]
const concepts = {
  kind: 'compare', mode: 'concepts', title: '订单与游客订单', relation: 'subset', predict: true,
  left: '游客订单', right: '订单',
  features: [
    { feature: '是否有单号', left: '有', right: '有' },
    { feature: '账号 ID', left: '空', right: '可为空' },
  ],
  examples: [
    { input: '游客下的单', left: true, right: true, reason: '游客也可以下单。' },
    { input: '会员下的单', left: false, right: true, reason: '这笔订单有关联账号。' },
  ],
}
const cards = [
  { kind: 'recall', title: '统计订单', front: 'COUNT(*) 统计了什么？',
    back: '所有匹配的行。', example: '例如三笔订单中的两笔来自游客，结果仍是 3。' },
  { kind: 'recall', title: '统计账号', front: 'COUNT(user_id) 忽略了什么？',
    back: '账号 ID 为空的记录。' },
]
const plan = [simulate, compare(4), concepts, ...cards].map(input => ({ name: 'learn_visual', input }))
await runProfile({
  work, driver: join(import.meta.dirname, 'driver.mjs'),
  archive: process.env.LEARN_ANYTHING_ARCHIVE,
  mock: { plan, answer: '可以开始动手了。' },
  onUrl: url => writeFileSync(join(work, 'web.url'), url, { mode: 0o600 }),
})
