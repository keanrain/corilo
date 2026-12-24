/** Authenticated tutor routes. Workspace paths come exclusively from live host sessions. */
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, openSync, closeSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync, fsyncSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_DECISION_TIMEOUT_MS,
  configureDecisions,
  getDecisionBackend,
  getDecisionConfig,
  getDecisionStatus,
  getGeminiDecisions,
  useAuxiliaryDecisions,
  useDecisionLogger,
  useGeminiDecisions,
} from './gemini-service.js'
import { bindLearnAuxiliarySlot, createAuxiliaryDecisionService } from './decision.js'
import { instanceLayout } from './instance.js'
import {
  computeLearnStats, exportNoteMarkdown, readMapSnapshot, readNoteSnapshot, saveMapSnapshot,
} from './model.js'
import { ensureMaterialReader } from './ingest.js'
import { registerLearnActionCardsHost } from './action-cards.js'
import { withWorkspaceWrite } from './store.js'
import { interact } from './practice.js'
import { createLearningTopics, standaloneTopicsRoot } from './topics.js'

export const name = 'learn-anything-ui'
export const Config = z.object({
  topicsRoot: z.string().description('Optional absolute directory for standalone learning topics. Defaults to the Corilo instance or ~/.dsh/corilo-learn-anything/topics.'),
  existingTopics: z.array(z.object({
    name: z.string().required(),
    cwd: z.string().required(),
    sessionId: z.string().description('Optional existing tutor Session to try on the first resume'),
  })).default([]),
  useDecisions: z.boolean().default(false).description('启用宿主 Gemini Decisions（优先）或 DSH 原生辅助模型。检索词、教材片段、笔记直觉、学习摘要和近期对话可能含粘贴的源码或敏感内容，私有项目建议保持关闭。'),
  decisionsIncludeRepoBlocks: z.boolean().default(false).description('允许向已启用的决策服务发送导入仓库的代码片段以重排检索结果。'),
  decisionTimeoutMs: z.natural().min(1).default(DEFAULT_DECISION_TIMEOUT_MS).description('决策请求的超时时间（毫秒）。'),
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
    fields: ['kpId'], valid: args => nonempty(args.kpId), run: (cwd, { kpId }) => readNoteSnapshot(cwd, kpId),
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
  const decisionSettings = ctx.get?.('learnDecisionSettings')
  const decisionsActive = decisionSettings
    ? Boolean(decisionSettings.getState().active)
    : (getDecisionConfig().enabled && Boolean(getGeminiDecisions()))
  const options = { session: ctx.sessions.get(sessionId), decisionsActive }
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

const MIN_DECISION_TIMEOUT_MS = 100
const MAX_DECISION_TIMEOUT_MS = 60_000

function ensurePlainDir(dir) {
  let existing = dir
  for (;;) {
    try {
      lstatSync(existing)
      break
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      existing = dirname(existing)
    }
  }
  if (realpathSync(existing) !== existing) throw new Error('Decision settings directory contains a symbolic link')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (realpathSync(dir) !== dir) throw new Error('Decision settings directory contains a symbolic link')
}

function readPersistedDecisions(filePath) {
  const stat = lstatSync(filePath, { throwIfNoEntry: false })
  if (!stat) return {}
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 16_384) {
    throw new Error('Decision settings file must be a small ordinary file without links')
  }
  const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
  if (!object(parsed) || parsed.version !== 1) throw new Error('Unsupported decision settings file')
  const result = {}
  if (parsed.useDecisions !== undefined) {
    if (typeof parsed.useDecisions !== 'boolean') throw new Error('Invalid persisted useDecisions')
    result.enabled = parsed.useDecisions
  }
  if (parsed.decisionsIncludeRepoBlocks !== undefined) {
    if (typeof parsed.decisionsIncludeRepoBlocks !== 'boolean') throw new Error('Invalid persisted decisionsIncludeRepoBlocks')
    result.includeRepoBlocks = parsed.decisionsIncludeRepoBlocks
  }
  if (parsed.decisionTimeoutMs !== undefined) {
    if (!Number.isSafeInteger(parsed.decisionTimeoutMs) || parsed.decisionTimeoutMs < MIN_DECISION_TIMEOUT_MS || parsed.decisionTimeoutMs > MAX_DECISION_TIMEOUT_MS) {
      throw new Error('Invalid persisted decisionTimeoutMs')
    }
    result.timeoutMs = parsed.decisionTimeoutMs
  }
  return result
}

function writePersistedDecisions(filePath, overrides) {
  const dir = dirname(filePath)
  ensurePlainDir(dir)
  const payload = {
    version: 1,
    ...(overrides.enabled !== undefined ? { useDecisions: overrides.enabled } : {}),
    ...(overrides.includeRepoBlocks !== undefined ? { decisionsIncludeRepoBlocks: overrides.includeRepoBlocks } : {}),
    ...(overrides.timeoutMs !== undefined ? { decisionTimeoutMs: overrides.timeoutMs } : {}),
  }
  const temp = join(dir, `.decisions-${randomUUID()}.tmp`)
  try {
    writeFileSync(temp, JSON.stringify(payload, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    const fd = openSync(temp, 'r')
    try { fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(temp, filePath)
    const dirFd = openSync(dir, 'r')
    try { fsyncSync(dirFd) } finally { closeSync(dirFd) }
  } catch (error) {
    try { unlinkSync(temp) } catch {}
    throw error
  }
}

export function createDecisionSettingsController(ctx, config = {}, { logger } = {}) {
  if (config.topicsRoot && !isAbsolute(config.topicsRoot)) throw new Error('Learning root must be absolute')
  const instance = instanceLayout()
  const root = resolve(config.topicsRoot || instance?.workspaces || standaloneTopicsRoot())
  const managed = instance?.workspaces === root ? instance : null
  const filePath = join(managed?.records ?? root, 'decisions.json')

  const base = {
    enabled: config.useDecisions === true,
    includeRepoBlocks: config.decisionsIncludeRepoBlocks === true,
    timeoutMs: Number.isSafeInteger(config.decisionTimeoutMs) && config.decisionTimeoutMs > 0
      ? config.decisionTimeoutMs
      : DEFAULT_DECISION_TIMEOUT_MS,
  }
  const isNonDefaultBase = {
    enabled: config.useDecisions === true,
    includeRepoBlocks: config.decisionsIncludeRepoBlocks === true,
    timeoutMs: Number.isSafeInteger(config.decisionTimeoutMs) && config.decisionTimeoutMs > 0
      && config.decisionTimeoutMs !== DEFAULT_DECISION_TIMEOUT_MS,
  }

  let persisted = {}
  try {
    persisted = readPersistedDecisions(filePath)
  } catch (error) {
    logger?.warn?.(`Could not read decision settings (${error?.message ?? error}); using configured defaults.`)
  }

  let service = null
  let auxiliaryService = null
  let releaseConfig = null

  function getConfig(legacyOverrides = {}) {
    const pick = (key) => {
      if (persisted[key] !== undefined) return persisted[key]
      if (isNonDefaultBase[key]) return base[key]
      if (legacyOverrides[key] !== undefined) return legacyOverrides[key]
      return base[key]
    }
    return {
      enabled: pick('enabled'),
      includeRepoBlocks: pick('includeRepoBlocks'),
      timeoutMs: pick('timeoutMs'),
    }
  }

  function syncGlobalConfig() {
    const next = getConfig()
    const previous = releaseConfig
    releaseConfig = configureDecisions(next)
    previous?.()
  }

  function setService(nextService) {
    service = nextService ?? null
  }

  function setAuxiliaryService(nextService) {
    auxiliaryService = nextService ?? null
  }

  function getState() {
    const cfg = getConfig()
    const activeService = service ?? auxiliaryService ?? getGeminiDecisions()
    const serviceAvailable = typeof activeService?.decide === 'function'
    return {
      useDecisions: cfg.enabled,
      decisionsIncludeRepoBlocks: cfg.includeRepoBlocks,
      decisionTimeoutMs: cfg.timeoutMs,
      serviceAvailable,
      backend: getDecisionBackend(activeService),
      active: cfg.enabled && serviceAvailable,
      lastStatus: getDecisionStatus(activeService),
    }
  }

  function save(patch = {}) {
    const next = { ...persisted }
    if (patch.useDecisions !== undefined) {
      if (typeof patch.useDecisions !== 'boolean') {
        throw Object.assign(new Error('useDecisions must be a boolean.'), { status: 400, code: 'INVALID_REQUEST' })
      }
      next.enabled = patch.useDecisions
    }
    if (patch.decisionsIncludeRepoBlocks !== undefined) {
      if (typeof patch.decisionsIncludeRepoBlocks !== 'boolean') {
        throw Object.assign(new Error('decisionsIncludeRepoBlocks must be a boolean.'), { status: 400, code: 'INVALID_REQUEST' })
      }
      next.includeRepoBlocks = patch.decisionsIncludeRepoBlocks
    }
    if (patch.decisionTimeoutMs !== undefined) {
      if (
        !Number.isSafeInteger(patch.decisionTimeoutMs)
        || patch.decisionTimeoutMs < MIN_DECISION_TIMEOUT_MS
        || patch.decisionTimeoutMs > MAX_DECISION_TIMEOUT_MS
      ) {
        throw Object.assign(
          new Error(`decisionTimeoutMs must be an integer between ${MIN_DECISION_TIMEOUT_MS} and ${MAX_DECISION_TIMEOUT_MS}.`),
          { status: 400, code: 'INVALID_REQUEST' },
        )
      }
      next.timeoutMs = patch.decisionTimeoutMs
    }
    writePersistedDecisions(filePath, next)
    persisted = next
    syncGlobalConfig()
    return getState()
  }

  function dispose() {
    releaseConfig?.()
    releaseConfig = null
    service = null
    auxiliaryService = null
  }

  syncGlobalConfig()
  return { getConfig, getState, save, setService, setAuxiliaryService, dispose }
}

const decisionActions = {
  'decisions/read': {
    fields: [],
    run: (settings) => settings.getState(),
  },
  'decisions/save': {
    fields: ['useDecisions', 'decisionsIncludeRepoBlocks', 'decisionTimeoutMs'],
    run: (settings, args) => settings.save(args),
  },
}

async function handleDecision(ctx, action, request) {
  const body = await readRequest(request)
  if (body instanceof Response) return body
  if (!only(body, action.fields)) return invalid()
  const settings = ctx.get?.('learnDecisionSettings')
  if (!settings) return failure(503, 'DECISIONS_UNAVAILABLE', 'Decision settings service unavailable.')
  try {
    request.signal.throwIfAborted()
    const value = await action.run(settings, body)
    request.signal.throwIfAborted()
    return Response.json({ ok: true, value }, { headers })
  } catch (error) {
    if (error?.status === 400) return failure(400, error.code || 'INVALID_REQUEST', error.message)
    return failure(503, 'STORE_UNAVAILABLE', 'Decision settings unavailable.')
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
  for (const [path, action] of Object.entries(decisionActions)) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: `/api/learn-anything/${path}`, methods: ['POST'], requestBody: 'streaming',
      fetch: request => handleDecision(ctx, action, request).catch(unavailable),
    }), `learn-anything.${path}`)
  }
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger?.(name)
  ctx.effect(() => useDecisionLogger(logger), 'learn-anything-ui.logger')
  const decisionSettings = createDecisionSettingsController(ctx, config, { logger })
  ctx.effect(() => () => decisionSettings.dispose(), 'learn-anything-ui.decisions-config')
  ctx.provide?.('learnDecisionSettings', decisionSettings)
  const auxiliarySlot = bindLearnAuxiliarySlot(ctx)
  ctx.inject?.(['geminiDecisions'], scope => {
    const svc = scope.geminiDecisions
    decisionSettings.setService(svc)
    scope.effect(() => useGeminiDecisions(svc), 'learn-anything-ui.geminiDecisions')
    scope.effect(() => () => decisionSettings.setService(null), 'learn-anything-ui.geminiDecisions-clear')
  })
  if (auxiliarySlot) {
    ctx.inject?.(['llm'], scope => {
      const auxSvc = createAuxiliaryDecisionService({
        ctx: scope,
        slot: auxiliarySlot,
        getPrimaryModel: () => ctx.get?.('agentDefaultModel')?.currentSelection?.(),
      })
      decisionSettings.setAuxiliaryService(auxSvc)
      scope.effect(() => useAuxiliaryDecisions(auxSvc), 'learn-anything-ui.auxiliaryDecisions')
      scope.effect(() => () => decisionSettings.setAuxiliaryService(null), 'learn-anything-ui.auxiliaryDecisions-clear')
    })
  }
  ctx.inject(['sessionController', 'sessionQuery', 'sessions'], scope => {
    const topics = createLearningTopics(scope, config)
    scope.effect(() => () => topics.close(), 'learn-anything.topic-registry')
    scope.provide('learningTopics', topics)
  })
  ctx.inject(['connection', 'sessions'], registerLearningApi)
  registerLearnActionCardsHost(ctx)
}
