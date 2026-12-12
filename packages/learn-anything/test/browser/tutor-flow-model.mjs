// Deterministic local Anthropic fixture for the native Web teaching-flow test.
// Tool calls are planned, but executed by the real tutor and examiner host.
import http from 'node:http'
import { readFileSync, appendFileSync } from 'node:fs'
const config = JSON.parse(readFileSync(process.env.FLOW_CONFIG, 'utf8'))
let serial = 0
http.createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    const input = JSON.parse(body)
    appendFileSync(process.env.FLOW_REQUESTS, body + '\n')
    const messages = input.messages
    const examiner = JSON.stringify(input.messages).includes('这是宿主发起的正式判题')
    let content
    const generation = messages.find((m) => m.role === 'user' && /FLOW_GENERATE_[01]/.test(JSON.stringify(m.content)) && !JSON.stringify(m.content).includes('tool_result'))
    if (generation) content = [{ type: 'text', text: config.generated[Number(/FLOW_GENERATE_([01])/.exec(JSON.stringify(generation.content))[1])] }]
    else if (examiner && JSON.stringify(input.messages).includes('只要有收入就接单')) {
      const grade = { verdict: 'wrong', questionType: 'scenario', difficulty: 1, novel: true, explainedRule: false,
        output: '应拒绝这次加急配送。', feedback: '遗漏了临时配送的支出。',
        correction: { rule: '比较这一步带来的收益和支出。', counterexample: '周末开店多收八十元，临时雇人却要一百元。' } }
      content = [{ type: 'text', text: JSON.stringify(grade) }]
    }
    else if (examiner) content = [{ type: 'text', text: JSON.stringify({ verdict: 'correct', questionType: JSON.stringify(input.messages).includes(config.questions[2]) ? 'rephrase' : JSON.stringify(input.messages).includes(config.questions[1]) ? 'discriminate-neg' : 'scenario', difficulty: 1, novel: true, explainedRule: true, feedback: '能把规则用于新情境。', output: '新增净收益 30 元，应该追加。' }) }]
    else {
      let userIndex = -1, userText = ''
      for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i]
        const text = typeof message.content === 'string' ? message.content : (message.content ?? []).filter((x) => x.type === 'text').map((x) => x.text).join('\n')
        if (message.role === 'user' && text) { userIndex = i; userText = text; break }
      }
      const shownCard = messages.flatMap((m) => Array.isArray(m.content) ? m.content : []).filter((x) => x.type === 'tool_use' && x.name === 'quiz_show').at(-1)?.input
      const results = messages.flatMap((m) => Array.isArray(m.content) ? m.content : []).filter((x) => x.type === 'tool_result')
      const text = results.map((r) => typeof r.content === 'string' ? r.content : r.content.map(b => b.text).join('\n')).join('\n')
      const quizIndex = shownCard?.examinerPrompt === 'FLOW_GENERATE_0' ? 0 : shownCard?.examinerRef ? Number([...text.matchAll(/【题目】([^\n]+)/g)].at(-1)?.[1] === config.questions[1]) : config.questions.indexOf(shownCard?.question)
      const scheduledTopic = /调用 learning_summary 读取主题 ([a-f0-9-]+)/.exec(userText)?.[1]
      const topicCommand = /FLOW_TOPIC ([a-z0-9_]+)(?: ([a-f0-9-]+))?/.exec(userText)
      const retryId = [...JSON.stringify(messages).matchAll(/retryOf=([\w.-]+)/g)].at(-1)?.[1]
      const stage = userText.includes('【终局任务】') ? 'finalTask' : userText.includes('【复查请求】') ? 'retry' : (scheduledTopic ? 'sum' : topicCommand?.[1]) ?? (userText.includes('FLOW_LAB') ? 'lab' : userText.includes('【SQL 练习】') ? 'labCheck' : userText.includes('FLOW_PLAN') ? 'plan' : userText.includes('FLOW_LEARN') ? 'learn' : /FLOW_QUIZ_(\d)/.test(userText) ? 'quiz' + /FLOW_QUIZ_(\d)/.exec(userText)[1] : userText.includes('FLOW_REVIEW') ? 'review' : 'grade' + quizIndex)
      const done = messages.slice(userIndex + 1).flatMap((m) => Array.isArray(m.content) ? m.content : []).filter((x) => x.type === 'tool_use').length
      const step = config[stage]?.[done]
      if (/【学习补给】直接讲：加印决策。[^\n]*（互动题 q-[^）]+）/u.test(userText)) {
        content = [{ type: 'text', text: '多印一本会少赚 3 元。新增收入 15 元减去新增成本 18 元，结果为负，所以不加印。' }]
      } else if (step) {
        const topicId = scheduledTopic ?? topicCommand?.[2]
        const args = { ...step.args, ...(topicId ? { topic_id: topicId } : {}) }
        if (step.name === 'mistakes_get' || (stage === 'grade0' && step.name === 'verification_record') || (stage === 'quiz0' && step.name === 'quiz_show')) args.retryOf = retryId
        if (args.examinerRef) args.examinerRef = [...text.matchAll(/examinerRef:"([a-f0-9]+)"/g)].at(-1)?.[1]
        if (args.quizId) args.quizId = /（互动题 ([^）]+)）/.exec(userText)?.[1] ?? 'missing-quiz-id'
        content = [{ type: 'tool_use', id: `flow-${++serial}`, name: step.name, input: args }]
      }
      else {
        const references = [...JSON.stringify(messages.slice(userIndex + 1)).matchAll(/learn-card:([^\\\s)]+)/g)].map((match) => match[1])
        content = [{ type: 'text', text: `${stage} 完成。\n\n` + (stage === 'review' ? messages.at(-1).content.filter((b) => b.type === 'tool_result').map((b) => typeof b.content === 'string' ? b.content : JSON.stringify(b.content)).join('\n') + '\n\n' : '') + [...new Set(references)].map((ref) => `[学习卡片](learn-card:${ref})`).join('\n\n') }]
      }
    }
    const id = `flow-message-${++serial}`
    if (!input.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model: input.model, stop_reason: 'end_turn', content, usage: { input_tokens: 1, output_tokens: 1 } })); return }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    event('message_start', { message: { id, type: 'message', role: 'assistant', model: input.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } })
    content.forEach((block, index) => {
      event('content_block_start', { index, content_block: block.type === 'text' ? { type: 'text', text: '' } : { type: 'tool_use', id: block.id, name: block.name, input: {} } })
      event('content_block_delta', { index, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
      event('content_block_stop', { index })
    })
    event('message_delta', { delta: { stop_reason: content[0].type === 'tool_use' ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
    event('message_stop', {})
    res.end()
  })
}).listen(Number(process.env.FLOW_MODEL_PORT), '127.0.0.1', () => console.log('ready'))
