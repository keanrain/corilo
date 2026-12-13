// Isolated Cordis observer. Keep prompts and raw results in the disposable profile.
import { readFileSync, writeFileSync } from 'node:fs'
import { openTutor, send } from '../test/boot/driver/session.mjs'

export const name = 'learn-flow-eval'
export const inject = ['sessionController', 'workspaceRegistry', 'agentPresets']

const visible = blocks => (blocks ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n')
async function run(ctx) {
  await ctx.get('loader')?.await()
  const agent = await openTutor(ctx)
  if (process.env.EVAL_WITH_DECISIONS && !ctx.get('geminiDecisions')?.decide) throw new Error('Missing decision companion')
  const turns = []
  for (const prompt of JSON.parse(readFileSync('../prompts.json', 'utf8'))) {
    const events = await send(agent, prompt)
    const calls = []
    const replies = []
    for (const { type, data } of events) {
      if (type === 'assistant/message') replies.push(visible(data.message.content))
      if (type === 'tool/call') {
        const args = typeof data.arguments === 'string' ? JSON.parse(data.arguments) : data.arguments
        calls.push({ id: data.callId, name: data.name, args })
      }
      if (type === 'tool/result') {
        const call = calls.find(c => c.id === data.message.toolCallId)
        if (call) {
          call.success = !data.message.isError && !data.error
          call.output = visible(data.message.content)
          call.active = data.meta?.learnStats?.decisionsActive
        }
      }
    }
    turns.push({ text: replies.join('\n').trim(), calls })
  }
  writeFileSync('../turns.json', JSON.stringify(turns))
}

export function apply(ctx) {
  const exit = ctx.get('appExit')
  run(ctx).then(() => exit(0), error => { console.error(error.message); exit(1) })
}
