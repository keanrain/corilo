import { existsSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { openTutor, send } from '../boot/driver/session.mjs'

export const inject = ['sessionController', 'workspaceRegistry']
async function prepare(ctx) {
  await ctx.get('loader')?.await()
  const agent = await openTutor(ctx)
  await send(agent, '接下来学习模型部署。')
  await ctx.sessionController.rename({ sessionId: agent.session.id, title: '模型部署' })
  writeFileSync('../ready', agent.session.id)
  while (!existsSync('../start')) await sleep(80)
  const events = await send(agent, '请依次练习分层、量化和调度。')
  const answers = events.filter(e => e.type === 'tool/result').map(e => e.data.meta?.learnInteraction)
  writeFileSync('../responses', JSON.stringify(answers))
}

export function apply(ctx) {
  prepare(ctx).catch(error => { console.error(error); ctx.get('appExit')(1) })
}
