// Loopback Messages transport. The real DSH agent decides when to continue
// after each tool. Replies to title generation don't consume a lesson turn.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

function respond(response, request, index, block) {
  const tool = block.type === 'tool_use'
  const stop = tool ? 'tool_use' : 'end_turn'
  const message = {
    id: 'msg_' + index, type: 'message', role: 'assistant', model: request.model,
    usage: { input_tokens: 20, output_tokens: 5 },
  }
  if (!request.stream) {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ...message, content: [block], stop_reason: stop }))
    return
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  const emit = (type, data) => response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  emit('message_start', { message: { ...message, content: [], stop_reason: null } })
  emit('content_block_start', { index: 0, content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' } })
  emit('content_block_delta', {
    index: 0, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text },
  })
  emit('content_block_stop', { index: 0 })
  emit('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: message.usage })
  emit('message_stop')
  response.end()
}

export async function startMock(config, directory) {
  const requests = []
  const turns = config.turns ?? [config]
  let turn = 0, step = 0
  function next(request) {
    const text = (text) => ({ type: 'text', text })
    if (!request.tools?.length) return text('SQL lab')
    const { plan = [], answer = '完成' } = turns[turn] ?? {}
    const call = plan[step]
    if (!call) {
      turn++
      step = 0
      return text(typeof answer === 'function' ? answer(request) : answer)
    }
    step++
    if (call.text !== undefined) {
      const value = typeof call.text === 'function' ? call.text(request) : call.text
      return text(typeof value === 'string' ? value : JSON.stringify(value))
    }
    const input = typeof call.input === 'function' ? call.input(request) : call.input
    return { type: 'tool_use', id: 'tu_' + requests.length, name: call.name, input: input ?? {} }
  }

  const server = createServer(async (req, res) => {
    try {
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) body += chunk
      const request = JSON.parse(body)
      const n = requests.push(request)
      writeFileSync(join(directory, 'req-' + String(n).padStart(4, '0') + '.json'), body)
      respond(res, request, n, next(request))
    } catch (error) {
      console.error('Mock provider failed', error)
      res.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    requests,
    close() { server.close(); server.closeAllConnections() },
  }
}
