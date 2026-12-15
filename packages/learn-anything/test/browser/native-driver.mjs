import { writeFileSync } from 'node:fs'
import { openTutor, send } from '../boot/driver/session.mjs'

export const inject = ['sessionController', 'workspaceRegistry']

async function prepare(ctx) {
  await ctx.get('loader')?.await()
  const agent = await openTutor(ctx)
  await ctx.sessionController.rename({ sessionId: agent.session.id, title: '模型计算' })
  writeFileSync('../ready', agent.session.id)
  await send(agent, '请出一道关于模型计算优化的单选题，然后让我选择后续练习。')
}

export function apply(ctx) {
  prepare(ctx).catch(error => { console.error(error); ctx.get('appExit')(1) })
}
