// Exercise the host-owned question panel even when a lesson uses the tutor's
// own card. The mock supplies one blocking tool call at a time.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runProfile } from '../boot/profile.mjs'

const work = process.argv[2]
const ask = question => ({ name: 'ask_user_question', input: { questions: [question] } })
const options = labels => labels.map(label => ({ label }))
const plan = [
  ask({
    id: 'layer', header: '单选', question: '把权重从高精度压成低精度（量化）、合并算子，主要由哪一层负责？',
    options: options(['模型与数据层', '计算与优化层', '运行时层', '服务与平台层', '应用与机器人层']),
  }),
  ask({
    id: 'choices', header: '多选', question: '接下来想看哪些例子？',
    multi_select: true, options: options(['权重量化', '请求排队', '算子融合']),
  }),
  ask({ id: 'notes', question: '用自己的话概括这两种做法。' }),
  ask({ id: 'later', question: '有其他想补充的吗？' }),
  ask({ id: 'cancel', question: '还要再练习吗？', options: options(['继续', '结束']) }),
]

await runProfile({
  work, driver: join(import.meta.dirname, 'native-driver.mjs'),
  archive: process.env.LEARN_ANYTHING_ARCHIVE, mock: { plan, answer: '已结束练习。' },
  onUrl: url => writeFileSync(join(work, 'web.url'), url, { mode: 0o600 }),
})
