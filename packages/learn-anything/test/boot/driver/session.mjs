// Public DSH Web services, shared by the real host checks and evaluation drivers.
export const FLASH_MODEL = Object.freeze({ provider: 'deepseek-official', model: 'deepseek-flash' })

export async function openTutor(ctx, sessionId = 'tutor-flow') {
  const workspace = await ctx.get('workspaceRegistry').create(process.cwd(), 'SQL')
  const sessions = ctx.get('sessionController')
  const created = await sessions.create({ workspaceId: workspace.id, agentPreset: 'learn-tutor', sessionId })
  if (created.sessionId !== sessionId) throw new Error('DSH did not retain the requested session ID')
  await sessions.selectModel({ sessionId: created.sessionId, ...FLASH_MODEL })
  const { agent, error } = await sessions.resolveAgent(created.sessionId)
  if (error) throw error
  await agent.whenIdle()
  return agent
}

export function events(agent, first = 0) {
  const { session } = agent
  return Array.from({ length: session.seq - first }, (_, i) => session.eventAt(first + i))
}

export async function send(agent, text) {
  const first = agent.session.seq
  agent.followup({ id: crypto.randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
  await agent.whenIdle()
  return events(agent, first)
}
