import z from '@deepseek-ai/schemastery'
import { runSqlLab } from './sql-lab.js'
import { createLearningTopics } from './topics.js'
import { learnStats } from './tools.js'
import { DEFAULT_GATE } from './mastery.js'
/** Authenticated UI actions resolve paths exclusively through an existing host session. */
import { readTargetMap, saveTargetMap, checkTargetStatement, exportTargetMarkdown } from './target-edit.js'
import { readOutline, saveOutline } from './tools/course.js'
import { withWorkspaceWrite, withWorkspaceRead } from './store.js'
import { readSettingsView, savePreferences, saveGlobalPreferences, resetPreferences, readGlobalPreferences } from './settings.js'
import { useGeminiDecisions } from './gemini-service.js'
import { testDecisionConnection } from './decision.js'
import { readFileSync } from 'node:fs'

// The client's English UI table, served on demand instead of shipping in the client bundle.
export const ENGLISH_UI = JSON.stringify(JSON.parse(readFileSync(new URL('../client/ui-en.json', import.meta.url), 'utf8')))

export const name = 'learn-anything-ui'
export const Config = z.object({
  topicsRoot: z.string().description('Managed learning root override for test instances'),
  existingTopics: z.array(z.object({
    name: z.string().required(),
    cwd: z.string().required(),
    sessionId: z.string().description('Optional existing tutor Session to try on the first resume'),
  })).default([]),
})
export function registerLearningApi(ctx, outline) {
  const actions = {
    'sql-lab/run': (_, { sql, task }) => runSqlLab(sql, task),
    'status/read': (cwd) => learnStats(cwd, new Date(), DEFAULT_GATE),
    'target/read': (cwd, args) => readTargetMap(cwd, args.kpId),
    'target/save': (cwd, args) => saveTargetMap(cwd, args),
    'target/check': (cwd, args, signal) => checkTargetStatement(cwd, args, signal),
    'target/export': (cwd, args) => exportTargetMarkdown(cwd, args.kpId),
    'settings/reset': async (cwd) => { await resetPreferences(cwd); return readSettingsView(cwd) },
    'settings/read': (cwd) => readSettingsView(cwd),
    'settings/save': async (cwd, args) => {
      await savePreferences(cwd, args.preferences)
      return readSettingsView(cwd)
    },
    'settings/test': (cwd, args, signal) => testDecisionConnection(cwd, args.decision, { signal }),
    ...(outline ? { 'outline/read': (cwd) => outline.readOutline(cwd), 'outline/save': (cwd, args) => outline.saveOutline(cwd, args) } : {}),
  }
  // Installation-wide settings need no tutor session; the host still authenticates the request.
  const globalActions = {
    'settings/global/read': () => readSettingsView(null),
    'settings/global/save': async (args) => { await saveGlobalPreferences(args.preferences); return readSettingsView(null) },
    'settings/global/test': async (args, signal) => testDecisionConnection(null, args.decision ?? (await readGlobalPreferences()).decision, { signal }),
  }
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/learn-anything/locale/en', methods: ['GET', 'HEAD'], requestBody: 'buffered',
    fetch: () => new Response(ENGLISH_UI, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' } }),
  }))
  for (const [action, run] of [...Object.entries(actions), ...Object.entries(globalActions)]) ctx.effect(() => ctx.connection.fetch.register({
    path: `/api/learn-anything/${action}`, methods: ['POST'], requestBody: 'streaming',
    async fetch(request) {
      const headers = { 'cache-control': 'no-store' }
      const errorResponse = (message, status) => Response.json({ ok: false, error: { message } }, { status, headers })
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return errorResponse('JSON required', 415)
      let args
      try {
        const reader = request.body?.getReader()
        if (!reader) return errorResponse('JSON required', 400)
        const chunks = []; let size = 0
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          size += chunk.value.byteLength
          if (size > (action === 'sql-lab/run' ? 4096 : 256000)) { await reader.cancel(); return errorResponse('Request too large', 413) }
          chunks.push(Buffer.from(chunk.value))
        }
        args = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch { return errorResponse('Invalid JSON', 400) }
      if (!args || typeof args !== 'object') return errorResponse('Invalid JSON', 400)
      if (action in globalActions) {
        try {
          if (action.endsWith('/test')) request.signal.throwIfAborted()
          const value = await run(args, request.signal)
          request.signal.throwIfAborted()
          return Response.json({ ok: true, value }, { headers })
        } catch (error) {
          const status = [400, 409, 502].includes(error.status) ? error.status : 503
          return errorResponse(status === 503 ? 'Settings unavailable' : error.message, status)
        }
      }
      if (typeof args.sessionId !== 'string') return errorResponse('Session required', 400)
      const session = ctx.sessions.get(args.sessionId)
      if (!session?.header.cwd) return errorResponse('Session unavailable', 404)
      if (session.header.agentPreset !== 'learn-tutor' || session.header.origin === 'subagent') return errorResponse('Tutor session required', 403)
      try {
        if (action === 'settings/test' || action === 'target/check' || action === 'sql-lab/run') {
          request.signal.throwIfAborted()
          const value = await run(session.header.cwd, args, request.signal)
          request.signal.throwIfAborted()
          return Response.json({ ok: true, value }, { headers })
        }
        const transaction = action.endsWith('/read') || action.endsWith('/export') ? withWorkspaceRead : withWorkspaceWrite
        const value = await transaction(session.header.cwd, async () => {
          request.signal.throwIfAborted()
          const value = await run(session.header.cwd, args, request.signal)
          request.signal.throwIfAborted()
          return value
        })
        return Response.json({ ok: true, value }, { headers })
      } catch (error) {
        if (action === 'sql-lab/run') {
          const unsupported = ['SQL_LAB_LIMIT', 'SQL_LAB_UNSUPPORTED'].includes(error.code)
          return errorResponse(unsupported ? 'Unsupported SQL for this exercise' : 'SQL exercise unavailable', unsupported ? 400 : 503)
        }
        const status = [400, 409, 502].includes(error.status) ? error.status : 503
        return Response.json({ ok: false, error: { message: status === 503 ? 'Learning notes unavailable. Your draft is retained; reopen to check the saved version.' : error.message } }, { status, headers })
      }
    },
  }))
}
export function apply(ctx, config = {}) {
  ctx.inject(['sessionController', 'sessionQuery', 'sessions'], (scope) => {
    const topics = createLearningTopics(scope, config)
    scope.effect(() => () => topics.close(), 'learn-anything.topic-registry')
    scope.provide('learningTopics', topics)
  })
  ctx.inject(['geminiDecisions'], (scope) => scope.effect(() => useGeminiDecisions(scope.geminiDecisions)))
  ctx.inject(['connection', 'sessions'], (scope) => registerLearningApi(scope, { readOutline, saveOutline }))
}
