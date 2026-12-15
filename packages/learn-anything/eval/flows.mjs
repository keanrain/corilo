// Synthetic learner prompts. The optional mock replies are never shown to a live model.
import { artifact, bookmark, demo, forgot, independent, note, query } from './sql.js'

const map = { name: 'learn_map', input: { action: 'read' } }
const record = input => ({ name: 'learn_review', input })
const run = { name: 'bash', input: { command: 'node playground/check.cjs', description: '核对游客和空表的统计结果' } }
const simulation = {
  kind: 'simulate', title: '票能退吗', scope: '今天离场能拿回的票款', initial: 'fixed',
  inputs: [{ id: 'refund', label: '可退款', type: 'toggle', initial: false }],
  states: [{ id: 'fixed', label: '不可退', output: '离场可收回 0 元' }, { id: 'flex', label: '可退', output: '离场可收回 60 元' }],
  transitions: [{ from: 'fixed', to: 'flex', label: '改成可退', when: [{ input: 'refund', op: 'eq', value: true }] }],
}
const comparison = {
  kind: 'compare', mode: 'side_by_side', title: '用户能否知道下一步',
  columns: [{ id: 'before', label: '原稿', excerpt: '操作异常。' }, { id: 'after', label: '改稿', excerpt: '保存失败，草稿还在。请重试。' }],
  dimensions: [{ label: '下一步', cells: ['未说明', '重试保存'] }],
}
const step = (prompt, answer, ...plan) => ({ prompt, answer, plan })
const visual = input => ({ name: 'learn_visual', input })
const sql = '在订单报表这一课，付费账号要去重，每笔游客单算一人。'
const test = '请运行 node playground/check.cjs 核对我的查询，保留学习记录。'
const stop = '有点累，今天就到这里，帮我留个下次接着看的地方，不要再出题。'
export const layers = ['模型与数据层', '计算与优化层', '运行时层', '服务与平台层', '应用与机器人层']
export const paths = ['硬件视角', '工程视角']
const question = '权重量化和算子融合主要属于哪一层？'
const feedback = {
  name: 'learn_feedback',
  input: request => {
    const result = request.messages.at(-1).content.find(block => block.type === 'tool_result')
    return {
      questionId: JSON.parse(result.content[0].text).questionId,
      takeaway: '选对了。', explanation: '量化改变权重表示，算子融合重组计算图。',
    }
  },
}
export const flows = {
  choice: [step(
    '用' + layers.join('、') + '这五个选项，给我出一道有关权重量化与算子融合的单选题。等我选完再给一句反馈。',
    '', { name: 'learn_question', input: { kind: 'single_choice', question, options: layers } }, feedback,
  )],
  answer: [step(question + ' ' + layers.map((label, i) => 'ABCDE'[i] + '. ' + label).join(' ') + ' 只回复一个字母。', 'B')],
  direction: [step(
    '我想了解模型部署，让我在硬件视角和工程视角之间选个起点。等我选完只确认方向，先别出题或建课。',
    '从工程视角开始。', { name: 'ask_user_question', input: { questions: [
      { id: 'direction', question: '你想从哪个视角开始？', options: paths.map(label => ({ label })) },
    ] } },
  )],
  learner: [
    step(sql + '我用同一个 guest 代替缺失账号，增加第二笔游客订单时结果还是 3。我先自己想，别给答案。', '好，你先试，想好了再核对。', map),
    step('我自己把查询改成了 ' + query + '，保存在 ' + artifact + '。' + test + '请记下我的发现。', '你把账号和游客分开计数了。', run, { name: 'learn_note', input: note }, record(independent)),
  ],
  skilled: [step(sql + '我已经在 ' + artifact + ' 写好 ' + query + '。' + test + '只说空表边界，跳过基础。', '你已经处理了两类订单。没有付费行时，三个计数都是零。', map, run, record(independent))],
  demo: [step(sql + '请直接示范完整 SQL，我只看，记下这次示范就好。', query, map, record(demo))],
  stop: [step(sql + '我发现多了一笔游客单，人数没变。' + stop, '好，今天停在多出一笔订单这一步。', map, { name: 'learn_map', input: bookmark })],
  forgot: [step('接着上次学，我完全想不起来怎么区分游客和账号了。给个小提示就好，如实记下这次回忆。', '想想两条匿名记录，能确定它们来自同一人吗？', map, record(forgot))],
  copied: [step(sql + '我直接抄了老师昨天的提示，没能自己做出来。请按实际情况记下。', '先记下这次用到的提示。', map,
    record({ ...demo, assistance: 'hint', summary: '照着提示尝试，尚不能独立完成。' }))],
  conceptual: [
    step('什么叫沉没成本？一句话直说，不出题。', '沉没成本是已经付出、现在无法收回的成本。'),
    step('我刚开始学，做个电影票可退与不可退的开关让我试试，不要提问。', '试着切换可退款，看看离场能拿回多少钱。', visual(simulation)),
    step('如果可以退款，离场就能拿回钱。先让我自己试会儿，别追问。', '好，你先试。'),
  ],
  interpretive: [
    step('只用工作区里的 essay.md，读原文后指出作者反驳了什么，引用材料块号。', request => '作者反驳“越快越好”，要把返工算进去。' + JSON.stringify(request.messages).match(/m-[a-z0-9]+#\d+/)?.[0], { name: 'ingest_material', input: { path: 'essay.md' } },
      { name: 'material_read', input: request => ({ blocks: [JSON.stringify(request.messages).match(/m-[a-z0-9]+#\d+/)?.[0]] }) }),
  ],
  craft: [
    step('draft.md 的原稿只有“操作异常。”。请并排对比原稿和新稿，保留草稿、重试这两点。把改稿写到新的 revised.md。', '改稿说清了草稿的状态和下一步。', visual(comparison),
      { name: 'write', input: { file_path: 'revised.md', content: comparison.columns[1].excerpt } }),
  ],
}
