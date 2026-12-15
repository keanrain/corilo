import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runProfile } from '../boot/profile.mjs'

const work = process.argv[2]
const ask = input => ({ name: 'learn_question', input })
const feedback = takeaway => ({ name: 'learn_feedback', input: req => ({
  questionId: JSON.stringify(req.messages.at(-1)).match(/[a-f0-9-]{36}/)?.[0] ?? 'missing',
  takeaway, explanation: '量化减少每个权重占用的位数，融合可以减少中间结果读写。',
  contrast: '调度决定何时、在哪里执行。', reference: '对照 FP16 和 INT8。',
}) })
const plan = [
  ask({
    kind: 'single_choice', topic: '模型部署', question: '把模型的计算变快、变小，比如量化权重或合并算子，主要由哪一层负责？',
    options: ['模型与数据层', '计算与优化层', '运行时层', '服务与平台层', '应用与机器人层'],
    hint: '先分清改变的是计算表示还是调度顺序。',
  }),
  feedback('关键在于改变了计算本身'),
  ask({ kind: 'multiple_choice', question: '哪些操作影响计算表示？', options: ['降低精度', '请求排队', '融合算子'] }),
  ask({ kind: 'reflection', question: '试着解释量化如何节省空间。' }),
  ask({ kind: 'reflection', question: '要再写一段吗？' }),
  ask({ kind: 'single_choice', question: '这次想直接看讲解吗？', options: ['一个例子', '换个场景'] }),
  feedback('从一个例子开始'),
  ask({ kind: 'single_choice', question: '哪一项改变了权重精度？', options: ['量化', '调度'] }),
]

await runProfile({
  work, driver: join(import.meta.dirname, 'practice-driver.mjs'),
  archive: process.env.LEARN_ANYTHING_ARCHIVE, mock: { turns: [{ answer: '先看看模型的分层。' }, { plan, answer: '练习已结束。' }] },
  onUrl: url => writeFileSync(join(work, 'web.url'), url, { mode: 0o600 }),
})
