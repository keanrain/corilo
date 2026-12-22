/** Authenticated tutor routes. Workspace paths come exclusively from live host sessions. */
import { randomUUID } from 'node:crypto'
import z from '@deepseek-ai/schemastery'
import { getDecisionConfig, getGeminiDecisions } from './gemini-service.js'
import {
  computeLearnStats, exportNoteMarkdown, readMapSnapshot, readNoteSnapshot, saveMapSnapshot, saveNoteLink, saveNoteSnapshot,
} from './model.js'
import { ensureMaterialReader } from './ingest.js'
import { registerLearnActionCardsHost } from './action-cards.js'
import { withWorkspaceWrite } from './store.js'
import { interact } from './practice.js'
import { createLearningTopics } from './topics.js'

export const name = 'learn-anything-ui'
export const Config = z.object({
  topicsRoot: z.string().description('Optional absolute directory for standalone learning topics. Defaults to the Corilo instance, /var/lib/deepseek-harness/corilo/instance/learning when present, or ~/.dsh/corilo-learn-anything/topics.'),
  existingTopics: z.array(z.object({
    name: z.string().required(),
    cwd: z.string().required(),
    sessionId: z.string().description('Optional existing tutor Session to try on the first resume'),
  })).default([]),
})

const MAX_BODY = 256_000
const headers = { 'cache-control': 'no-store' }
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const only = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key))
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const failure = (status, code, message, details) =>
  Response.json({ ok: false, error: { code, message, ...details } }, { status, headers })
const invalid = () => failure(400, 'INVALID_REQUEST', 'Invalid learning request.')
const unavailable = () => failure(503, 'STORE_UNAVAILABLE', 'Learning data unavailable. Reopen to check the saved version.')
const tooLarge = () => failure(413, 'PAYLOAD_TOO_LARGE', 'Request exceeds 256000 bytes.')

async function readRequest(request) {
  const json = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json'
  let oversized = Number(request.headers.get('content-length')) > MAX_BODY
  try {
    const chunks = []
    let size = 0
    // DSH's HTTP bridge destroys a socket if a streaming request is left unread.
    // Drain rejected bodies to EOF, retaining no further bytes after a rejection.
    for await (const chunk of request.body ?? []) {
      if (!json || oversized) continue
      size += chunk.byteLength
      if (size > MAX_BODY) {
        oversized = true
        chunks.length = 0
      } else {
        chunks.push(chunk)
      }
    }
    if (!json) return failure(415, 'UNSUPPORTED_MEDIA_TYPE', 'JSON required.')
    if (oversized) return tooLarge()
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)))
  } catch {
    return invalid()
  }
}

const mapRead = (cwd, _args, options) => readMapSnapshot(cwd, new Date(), options)
const noteRead = (cwd, { kpId }) => readNoteSnapshot(cwd, kpId)
const actions = {
  'question/interact': {
    fields: ['callId', 'questionId', 'action', 'selected', 'answer'],
    valid: ({ callId, action, questionId }) => nonempty(callId) && (action === 'open' ||
      (nonempty(questionId) && ['hint', 'skip', 'explain', 'answer'].includes(action))),
    run: (_cwd, args, { session }) => interact(session, args),
  },
  'status/read': {
    fields: [],
    run: (cwd, _args, options) => computeLearnStats(cwd, new Date(), options),
  },
  'material/prepare-reader': {
    fields: ['ref'],
    valid: ({ ref }) => nonempty(ref),
    writeLock: true,
    run: (cwd, { ref }) => ensureMaterialReader(cwd, ref),
  },
  'map/read': { fields: [], run: mapRead },
  'map/save': {
    fields: ['expected', 'patch'],
    valid: ({ patch }) => only(patch, ['kpStatus', 'goal', 'domain', 'capstone', 'chapters', 'resources']),
    run: (cwd, args, options) => saveMapSnapshot(cwd, args, new Date(), options),
    latest: mapRead,
  },
  'note/read': {
    fields: ['kpId'], valid: args => nonempty(args.kpId), run: noteRead,
  },
  'note/link': {
    fields: ['kpId', 'expected', 'previous', 'link'],
    valid: args => nonempty(args.kpId),
    run: saveNoteLink,
    latest: noteRead,
  },
  'note/save': {
    fields: ['kpId', 'expected', 'intuition', 'upsertEntries', 'removeEntryIds'],
    valid: ({ kpId, intuition, upsertEntries, removeEntryIds }) => nonempty(kpId) &&
      (intuition !== undefined || upsertEntries !== undefined || removeEntryIds !== undefined) &&
      (upsertEntries === undefined || (Array.isArray(upsertEntries) &&
        upsertEntries.every(entry => only(entry, ['id', 'kind', 'text', 'source'])))),
    run: (cwd, args) => saveNoteSnapshot(cwd, args),
    latest: noteRead,
  },
  'note/export': {
    fields: ['kpId', 'notebookOnly', 'locale'],
    valid: ({ kpId, notebookOnly, locale }) => (locale === undefined || ['zh', 'en'].includes(locale)) && (kpId === undefined || nonempty(kpId)) &&
      (notebookOnly === undefined || (notebookOnly === true && nonempty(kpId))),
    run: (cwd, { kpId, notebookOnly, locale }) => exportNoteMarkdown(cwd, kpId, { notebookOnly, locale }),
  },
}

function authorize(ctx, sessionId) {
  const session = ctx.sessions.get(sessionId)
  if (!session?.header?.cwd) return failure(404, 'NOT_FOUND', 'Session unavailable.')
  // A blank session can switch preset. Its creation header stays immutable.
  const presets = ctx.get?.('agentPresets')
  const preset = presets ? presets.presetForSession(session) : session.header.agentPreset
  if (preset !== 'learn-tutor' || session.header.origin === 'subagent' || session.header.delegationDepth > 0 ||
      ctx.get?.('workspaceRegistry')?.archivedSessionIds.includes(sessionId)) {
    return failure(403, 'FORBIDDEN_SESSION', 'An active tutor session is required.')
  }
  return session.header.cwd
}

async function handle(ctx, action, request) {
  const body = await readRequest(request)
  if (body instanceof Response) return body
  if (!object(body) || !nonempty(body.sessionId)) return invalid()
  const { sessionId, ...args } = body
  const cwd = authorize(ctx, sessionId)
  if (cwd instanceof Response) return cwd
  const expectsRevision = Boolean(action.latest)
  const useWriteLock = Boolean(action.latest || action.writeLock)
  if (!only(args, action.fields) || (expectsRevision && !nonempty(args.expected)) || (action.valid && !action.valid(args))) {
    return invalid()
  }
  const options = { session: ctx.sessions.get(sessionId), decisionsActive: getDecisionConfig().enabled && Boolean(getGeminiDecisions()) }
  try {
    const run = async () => {
      request.signal.throwIfAborted()
      if (useWriteLock) {
        // A queued request may outlive a session, an archive or a preset change.
        const authorized = authorize(ctx, sessionId)
        if (authorized instanceof Response) return authorized
        if (authorized !== cwd) return failure(403, 'FORBIDDEN_SESSION', 'The workspace changed.')
      }
      const value = await action.run(cwd, args, options)
      request.signal.throwIfAborted()
      return value
    }
    // Each read action owns one snapshot. An outer full read would fetch all
    // notebooks and event history before a compact status or map request.
    const value = await (useWriteLock ? withWorkspaceWrite(cwd, run) : run())
    return value instanceof Response ? value : Response.json({ ok: true, value }, { headers })
  } catch (error) {
    if (error.code === 'MIGRATION_REQUIRED') return failure(409, error.code, 'Migrate JSON learner records to SQLite before opening this workspace.')
    if (error.status === 400) return failure(400, 'INVALID_REQUEST', error.message)
    if (error.status === 404) return failure(404, 'NOT_FOUND', error.message)
    if (error.status === 413) {
      const { code, message, maxBytes, actualBytes } = error
      return failure(413, code, message, { maxBytes, actualBytes })
    }
    if (error.status === 409 && expectsRevision) {
      // A competing process may win the SQLite CAS *after* the model's revision
      // check. Read a fresh snapshot outside the failed transaction. Never replay.
      const latest = error.latest ?? await action.latest(cwd, args, options)
      if (latest) return failure(409, 'REVISION_CONFLICT', 'The saved version changed.', { latest })
      return failure(404, 'NOT_FOUND', 'Course unavailable.')
    }
    return unavailable()
  }
}

function topicRank(topic) {
  if (topic.error) return 4
  if (topic.due > 0) return 0
  if (topic.next?.kind === 'continue') return 1
  if (topic.next?.kind === 'plan') return 2
  if (topic.next?.kind === 'complete') return 3
  return 3
}

const topicActions = {
  'topics/list': {
    fields: [],
    async run(topics) {
      const listed = topics.list()
      const entries = []
      for (let index = 0; index < listed.length; index++) {
        const { topicId, name } = listed[index]
        try {
          const summary = await topics.summary(topicId)
          const { courseName, mastered, total, due, next } = summary
          entries.push({
            index,
            item: {
              topicId, name, courseName, mastered, total, due, next,
              ...(summary.resume ? { resume: summary.resume } : {}),
            },
          })
        } catch (err) {
          entries.push({
            index,
            item: {
              topicId, name, courseName: null, mastered: 0, total: 0, due: 0,
              next: { kind: 'plan' },
              error: err?.code === 'MIGRATION_REQUIRED' ? 'MIGRATION_REQUIRED' : 'STORE_UNAVAILABLE',
            },
          })
        }
      }
      entries.sort((a, b) => {
        const rank = topicRank(a.item) - topicRank(b.item)
        if (rank !== 0) return rank
        if (!a.item.error && a.item.due > 0) {
          const due = b.item.due - a.item.due
          if (due !== 0) return due
        }
        return a.index - b.index
      })
      const items = entries.map(entry => entry.item)
      const dueTopics = items.filter(t => !t.error && t.due > 0).length
      const dueTotal = items.reduce((sum, t) => sum + (t.error ? 0 : (t.due || 0)), 0)
      return { dueTopics, dueTotal, topics: items }
    },
  },
  'topics/create': {
    fields: ['name', 'open', 'requestId'],
    async run(topics, { name, open, requestId }, request) {
      if (typeof name !== 'string' || (open !== undefined && typeof open !== 'boolean') ||
          (requestId !== undefined && !nonempty(requestId))) {
        return invalid()
      }
      if (!name.trim()) return failure(400, 'EMPTY_TITLE', 'Topic name is required.')
      const reqId = requestId ?? randomUUID()
      if (open !== false && !/^[a-zA-Z0-9_.:-]{1,155}$/.test(reqId)) {
        return failure(400, 'INVALID_REQUEST', 'Learning topic requests need a stable request ID')
      }
      const created = topics.create(name, reqId)
      if (open === false) return { ...created, sessionId: null, created: false }
      return await topics.open({
        topicId: created.topicId, mode: 'resume', requestId: `${reqId}:open`, signal: request.signal,
      })
    },
  },
  'topics/rename': {
    fields: ['topicId', 'name'],
    run(topics, { topicId, name }) {
      if (!nonempty(topicId) || typeof name !== 'string') return invalid()
      if (!name.trim()) return failure(400, 'EMPTY_TITLE', 'Topic name is required.')
      return topics.rename(topicId, name)
    },
  },
  'topics/open': {
    fields: ['topicId', 'mode', 'requestId'],
    async run(topics, { topicId, mode = 'resume', requestId }, request) {
      if (!nonempty(topicId) || !['resume', 'fresh'].includes(mode) ||
          (requestId !== undefined && !nonempty(requestId))) {
        return invalid()
      }
      return await topics.open({ topicId, mode, requestId: requestId ?? randomUUID(), signal: request.signal })
    },
  },
}

function mapTopicError(error) {
  if (error?.code === 'MIGRATION_REQUIRED') {
    return failure(409, 'MIGRATION_REQUIRED', 'Migrate JSON learner records to SQLite before opening this workspace.')
  }
  const message = typeof error?.message === 'string' ? error.message : ''
  if (error?.code === 'TOPIC_NOT_FOUND' || message === 'Learning topic not found') {
    return failure(404, 'NOT_FOUND', message)
  }
  if (error?.code === 'SESSION_UNAVAILABLE' || /no longer available/i.test(message)) {
    return failure(410, 'SESSION_UNAVAILABLE', message)
  }
  if (/already exists|already uses another workspace/i.test(message)) {
    return failure(409, 'DUPLICATE_TOPIC', message)
  }
  if (/Topic name|Invalid learning topic ID|Choose resume or fresh|stable request ID|different parameters/i.test(message)) {
    return failure(400, 'INVALID_REQUEST', message)
  }
  return unavailable()
}

async function handleTopic(ctx, action, request) {
  const body = await readRequest(request)
  if (body instanceof Response) return body
  if (!only(body, action.fields)) return invalid()
  const topics = ctx.get?.('learningTopics')
  if (!topics) return failure(503, 'TOPICS_UNAVAILABLE', 'Learning topics service unavailable.')
  try {
    request.signal.throwIfAborted()
    const value = await action.run(topics, body, request)
    if (value instanceof Response) return value
    request.signal.throwIfAborted()
    return Response.json({ ok: true, value }, { headers })
  } catch (error) {
    return mapTopicError(error)
  }
}

export function registerLearningApi(ctx) {
  for (const [path, action] of Object.entries(actions)) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: `/api/learn-anything/${path}`, methods: ['POST'], requestBody: 'streaming',
      fetch: request => handle(ctx, action, request).catch(unavailable),
    }), `learn-anything.${path}`)
  }
  for (const [path, action] of Object.entries(topicActions)) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: `/api/learn-anything/${path}`, methods: ['POST'], requestBody: 'streaming',
      fetch: request => handleTopic(ctx, action, request).catch(unavailable),
    }), `learn-anything.${path}`)
  }
}

export function apply(ctx, config = {}) {
  ctx.inject(['sessionController', 'sessionQuery', 'sessions'], scope => {
    const topics = createLearningTopics(scope, config)
    scope.effect(() => () => topics.close(), 'learn-anything.topic-registry')
    scope.provide('learningTopics', topics)
  })
  ctx.inject(['connection', 'sessions'], registerLearningApi)
  registerLearnActionCardsHost(ctx)
}
