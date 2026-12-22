import { randomUUID } from 'node:crypto'
import { accessSync, constants as fsConstants, lstatSync, mkdirSync, realpathSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { bindTopic, instanceLayout, recordRoot } from './instance.js'
import { topicSchema, checkTopicSchema } from './topic-schema.js'
import { readMapSnapshot } from './model.js'
import { retargetReviewReminder } from './reminder.js'

const TUTOR = 'learn-tutor'
const INSTANCE = '/var/lib/deepseek-harness/corilo/instance'
const LEARNING_ROOT = join(INSTANCE, 'learning')
const HISTORICAL_NOTES = join(INSTANCE, 'notes')
const queues = new Map()

export function standaloneTopicsRoot(env = process.env, legacyInstance = INSTANCE) {
  const dshHome = env.DSH_HOME?.trim()
  if (dshHome && isAbsolute(dshHome)) return join(resolve(dshHome), 'corilo-learn-anything', 'topics')
  const legacyLearning = join(legacyInstance, 'learning')
  try {
    if (lstatSync(join(legacyInstance, 'data', 'learning', 'topics.sqlite'), { throwIfNoEntry: false })) {
      return join(homedir(), '.dsh', 'corilo-learn-anything', 'topics')
    }
    const learningStat = lstatSync(legacyLearning, { throwIfNoEntry: false })
    if (learningStat?.isDirectory()) {
      accessSync(legacyLearning, fsConstants.R_OK | fsConstants.W_OK | fsConstants.X_OK)
      return legacyLearning
    }
    if (!learningStat) {
      const instanceStat = lstatSync(legacyInstance, { throwIfNoEntry: false })
      if (instanceStat?.isDirectory()) {
        accessSync(legacyInstance, fsConstants.W_OK | fsConstants.X_OK)
        return legacyLearning
      }
    }
  } catch {
    // EACCES/EPERM/ENOTDIR/EROFS on the legacy host directory must not crash standalone startup.
  }
  return join(homedir(), '.dsh', 'corilo-learn-anything', 'topics')
}

function inOrder(key, operation) {
  const previous = queues.get(key) ?? Promise.resolve()
  const result = previous.then(operation)
  const tail = result.then(() => {}, () => {})
  queues.set(key, tail)
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key) })
  return result
}

function directory(path) {
  const cwd = realpathSync(path)
  if (cwd !== path) {
    throw Object.assign(new Error('Learning workspace path changed or contains a symbolic link'), { code: 'LEARNING_WORKSPACE_LINK' })
  }
  if (!statSync(cwd).isDirectory()) throw new Error('Learning workspace must be a directory')
  return cwd
}

function ensureRoot(path) {
  let existing = path
  for (;;) {
    try {
      lstatSync(existing)
      break
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      existing = dirname(existing)
    }
  }
  directory(existing)
  mkdirSync(path, { recursive: true, mode: 0o700 })
  directory(path)
}

function contains(parent, child) {
  const path = relative(parent, child)
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep))
}

function topicName(value) {
  if (typeof value !== 'string') throw new Error('Topic name is required')
  const name = value.trim().normalize('NFKC').replace(/\s+/gu, ' ')
  if (!name || name.length > 120 || /[\p{Cc}\p{Cf}]/u.test(name)) throw new Error('Topic name must be 1–120 characters')
  return name
}

function getTopicInput(topicId) {
  if (typeof topicId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(topicId)) throw new Error('Invalid learning topic ID')
}

function validRequestId(requestId) {
  return typeof requestId === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(requestId)
}

function publicTopic(topic) {
  return { topicId: topic.id, name: topic.name }
}

function nextAction(view) {
  if (!view?.stats.total) return { next: { kind: 'plan' } }
  const { stats } = view
  const active = view.chapters.flatMap(ch => ch.kps).filter(kp => kp.status !== 'skipped')
  // Only the public target may cross into the coordinator. The bookmark itself
  // can contain hints, personal work and filenames meant for the tutor.
  const bookmark = stats.resume && active.find(kp => kp.id === stats.resume.kpId)
  if (stats.due) {
    const review = { next: { kind: 'review' } }
    if (bookmark) review.resume = { id: bookmark.id, title: bookmark.title }
    return review
  }
  // The route cursor skips self-marked fluent points. Their capabilities may
  // still be unverified when there are no more ordinary lessons to suggest.
  const target = bookmark ?? stats.current ?? active.find(kp => !kp.verified)
  if (target) return { next: { kind: 'continue', id: target.id, title: target.title } }
  return { next: { kind: 'complete' } }
}

export function createLearningTopics(ctx, config = {}) {
  if (config.topicsRoot && !isAbsolute(config.topicsRoot)) throw new Error('Learning root must be absolute')
  const instance = instanceLayout()
  const root = resolve(config.topicsRoot || instance?.workspaces || standaloneTopicsRoot())
  const managed = instance?.workspaces === root ? instance : null
  let db

  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function saveTopic(name, cwd, lastSessionId = null) {
    const key = name.toLowerCase()
    const registered = cwd && db.prepare('SELECT * FROM topics WHERE cwd = ?').get(cwd)
    if (registered) return registered
    const named = db.prepare('SELECT * FROM topics WHERE name_key = ?').get(key)
    if (named && !cwd) return named
    if (named) throw new Error('A topic with this name already uses another workspace. Choose a distinct name.')
    const id = randomUUID()
    if (cwd) {
      if (contains(root, cwd) || contains(cwd, root)) {
        throw new Error('An existing workspace must be separate from the managed topic directory')
      }
      const overlaps = db.prepare('SELECT cwd FROM topics').all().some((topic) =>
        contains(topic.cwd, cwd) || contains(cwd, topic.cwd))
      if (overlaps) throw new Error('An existing workspace overlaps another registered topic')
    } else {
      directory(root)
      cwd = join(root, id)
      mkdirSync(cwd, { mode: 0o700 })
      if (managed) bindTopic(managed, id)
    }
    db.prepare('INSERT INTO topics (id, name, name_key, cwd, last_session_id) VALUES (?, ?, ?, ?, ?)')
      .run(id, name, key, cwd, lastSessionId)
    return { id, name, cwd }
  }

  function initialize() {
    if (!managed && root === join(dirname(root), 'learning') &&
        lstatSync(join(dirname(root), 'data/learning/topics.sqlite'), { throwIfNoEntry: false })) {
      throw new Error('Managed topic registry requires its original Corilo instance')
    }
    ensureRoot(root)
    if (managed) {
      if (lstatSync(join(root, 'topics.sqlite'), { throwIfNoEntry: false })) throw new Error('Legacy topics require explicit offline migration')
      ensureRoot(join(managed.records, 'topics'))
    }
    const registry = join(managed?.records ?? root, 'topics.sqlite')
    const stat = lstatSync(registry, { throwIfNoEntry: false })
    if (managed && !stat && (readdirSync(join(managed.records, 'topics')).length ||
        readdirSync(root).some(name => /^[a-f0-9-]{36}$/.test(name)))) {
      throw new Error('Managed topics exist without a registry. Restore the original registry before continuing.')
    }
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Learning topic registry must be an unlinked ordinary file')
    for (const suffix of ['-shm', '-wal', '-journal']) {
      const extra = lstatSync(registry + suffix, { throwIfNoEntry: false })
      if (extra && (!stat || !extra.isFile() || extra.nlink !== 1)) throw new Error('Unsafe topic registry sidecar')
    }
    db = new DatabaseSync(registry)
    try {
      db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;')
      if (managed) {
        if (stat) checkTopicSchema(db)
        db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;')
      }
      if (!managed || !stat) transaction(() => db.exec(topicSchema))
      transaction(() => {
        for (const entry of config.existingTopics ?? []) {
          if (!isAbsolute(entry.cwd ?? '')) throw new Error('Existing learning workspaces require an absolute host configuration path')
          const cwd = directory(resolve(entry.cwd))
          if (managed && cwd !== join(dirname(root), 'notes')) throw new Error('Managed instances may register only their own historical notes workspace')
          if (!managed && root === LEARNING_ROOT && cwd !== HISTORICAL_NOTES) {
            throw new Error('Only the historical notes workspace can be registered outside the managed learning directory')
          }
          saveTopic(topicName(entry.name), cwd, entry.sessionId || null)
        }
      })
    } catch (error) {
      close()
      throw error
    }
  }

  function close() {
    db?.close()
    db = undefined
  }

  function ready() {
    if (!db) initialize()
  }

  function getTopic(topicId) {
    getTopicInput(topicId)
    const topic = db.prepare('SELECT * FROM topics WHERE id = ?').get(topicId)
    if (!topic) throw Object.assign(new Error('Learning topic not found'), { code: 'TOPIC_NOT_FOUND' })
    return topic
  }

  function workspace(topic) {
    const cwd = directory(topic.cwd)
    const historical = managed ? cwd === join(dirname(root), 'notes') : root === LEARNING_ROOT ? cwd === HISTORICAL_NOTES : !contains(root, cwd)
    if (!historical && cwd !== join(root, topic.id)) throw new Error('Learning workspace is outside its topic directory')
    if (managed && !historical) recordRoot(cwd, managed)
    return cwd
  }

  async function lookup(sessionId, cwd, signal) {
    if (!sessionId) return 'missing'
    if (ctx.get('workspaceRegistry')?.archivedSessionIds.includes(sessionId)) return 'invalid'
    let observation
    try {
      observation = await ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' })
    } catch (error) {
      if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return 'missing'
      throw error
    }
    using owned = observation
    const { header, events } = owned
    const selected = events.findLast((event) => event.type === 'agent-preset/selected')?.data.agentPreset
    if (!header.cwd || header.origin === 'subagent' || header.delegationDepth > 0 ||
        (selected ?? header.agentPreset) !== TUTOR) return 'invalid'
    try { return directory(header.cwd) === cwd ? 'valid' : 'invalid' } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'LEARNING_WORKSPACE_LINK') return 'invalid'
      throw error
    }
  }

  async function attach(cwd, name, sessionId) {
    const registry = ctx.get('workspaceRegistry')
    if (!registry) return
    // Blank Sessions need a registered Workspace to enable the composer.
    const workspace = await registry.create(directory(cwd), name)
    if (workspace.path !== cwd) throw new Error('DSH workspace path changed')
    await workspace.attachSession(sessionId)
  }

  function result(topic, receipt) {
    return { ...publicTopic(topic), sessionId: receipt.session_id, created: Boolean(receipt.created) }
  }

  // DSH captures tool declarations synchronously at the start of each step.
  // Execution still needs the observed turn's permission check below.
  function allowsCoordinatorSession(session) {
    return Boolean(session?.id && session.header?.id === session.id &&
      session.header.origin !== 'subagent' && !(session.header.delegationDepth > 0) &&
      !ctx.get('workspaceRegistry')?.archivedSessionIds.includes(session.id))
  }

  return {
    close,
    allowsCoordinatorSession,
    async allowsCoordinator(session, signal, requireUser = false) {
      if (!allowsCoordinatorSession(session)) return false
      using observation = await ctx.sessionQuery.observeSession(session.id, { signal, projectionMode: 'none' })
      // DSH has one owner per Host. Shared peers can contribute to a turn, but may
      // not use that turn to discover the owner's learning workspaces or sessions.
      const { events, header } = observation
      if (!allowsCoordinatorSession({ id: session.id, header })) return false
      let ownerMessage = false
      for (let index = events.length - 1; index >= 0; index--) {
        const event = events[index]
        if (event.type === 'turn/start') break
        if (event.type !== 'user/message') continue
        if (event.data.source?.principal) return false
        if (event.data.source?.kind === 'user') ownerMessage = true
      }
      return ownerMessage || !requireUser
    },
    list() {
      ready()
      return db.prepare('SELECT id, name FROM topics ORDER BY name_key, id').all().map(publicTopic)
    },
    create(displayName, requestId) {
      ready()
      const name = topicName(displayName)
      if (requestId !== undefined && !validRequestId(requestId)) throw new Error('A stable request ID is required')
      return transaction(() => {
        const receipt = requestId && db.prepare('SELECT * FROM create_requests WHERE request_id = ?').get(requestId)
        if (receipt) {
          if (receipt.name_key !== name.toLowerCase()) throw new Error('This request ID was already used with different parameters')
          return publicTopic(getTopic(receipt.topic_id))
        }
        const topic = saveTopic(name)
        if (requestId) db.prepare('INSERT INTO create_requests VALUES (?, ?, ?)').run(requestId, name.toLowerCase(), topic.id)
        return publicTopic(topic)
      })
    },
    rename(topicId, displayName) {
      ready()
      const name = topicName(displayName)
      return transaction(() => {
        const topic = getTopic(topicId)
        const nameKey = name.toLowerCase()
        const other = db.prepare('SELECT id FROM topics WHERE name_key = ?').get(nameKey)
        if (other && other.id !== topic.id) throw new Error('A topic with this name already exists. Choose a distinct name.')
        db.prepare('UPDATE topics SET name = ?, name_key = ? WHERE id = ?').run(name, nameKey, topic.id)
        return publicTopic({ ...topic, name })
      })
    },
    async open({ topicId, mode, requestId, signal }) {
      if (!['resume', 'fresh'].includes(mode)) throw new Error('Choose resume or fresh')
      if (!validRequestId(requestId)) {
        throw new Error('A stable request ID is required')
      }
      getTopicInput(topicId)
      ready()
      return inOrder(join(root, topicId), async () => {
        signal?.throwIfAborted()
        const topic = getTopic(topicId)
        const cwd = workspace(topic)
        let receipt = db.prepare('SELECT * FROM open_requests WHERE request_id = ?').get(requestId)
        if (receipt && (receipt.topic_id !== topicId || receipt.mode !== mode)) {
          throw new Error('This request ID was already used with different parameters')
        }
        if (receipt?.complete) {
          if (await lookup(receipt.session_id, cwd, signal) !== 'valid') {
            throw Object.assign(new Error('The session from this request is no longer available. Open the topic again with a new request.'), { code: 'SESSION_UNAVAILABLE' })
          }
          await attach(cwd, topic.name, receipt.session_id)
          return result(topic, receipt)
        }
        if (!receipt) {
          const resume = mode === 'resume' && await lookup(topic.last_session_id, cwd, signal) === 'valid'
          signal?.throwIfAborted()
          receipt = transaction(() => {
            const sessionId = resume ? topic.last_session_id : `session-${randomUUID()}`
            const created = resume ? 0 : 1
            db.prepare('INSERT INTO open_requests VALUES (?, ?, ?, ?, ?, ?)').run(requestId, topicId, mode, sessionId, created, resume ? 1 : 0)
            return { session_id: sessionId, created, complete: resume ? 1 : 0 }
          })
          if (resume) {
            await attach(cwd, topic.name, receipt.session_id)
            return result(topic, receipt)
          }
        }
        const status = await lookup(receipt.session_id, cwd, signal)
        if (status === 'invalid') throw Object.assign(new Error('The session reserved for this request is no longer available'), { code: 'SESSION_UNAVAILABLE' })
        if (status === 'missing') {
          signal?.throwIfAborted()
          workspace(topic)
          // DSH creates a missing named Session with this exact ID. Reserve it durably first
          // so a lost reply can find the same Session even after the learner starts chatting.
          const opened = await ctx.sessionController.create({ cwd, agentPreset: TUTOR, sessionId: receipt.session_id })
          if (opened.sessionId !== receipt.session_id) throw new Error('DSH did not create the reserved learning session')
        }
        const live = ctx.sessions.get(receipt.session_id)
        if (live && !await ctx.sessions.flush(live)) throw new Error('DSH session persistence is unavailable')
        if (await lookup(receipt.session_id, cwd) !== 'valid') {
          throw new Error('The reserved tutor Session could not be verified')
        }
        await attach(cwd, topic.name, receipt.session_id)
        transaction(() => {
          db.prepare('UPDATE open_requests SET complete = 1 WHERE request_id = ?').run(requestId)
          db.prepare('UPDATE topics SET last_session_id = ? WHERE id = ?').run(receipt.session_id, topicId)
        })
        return result(topic, receipt)
      })
    },
    async migrateReminder(topicId, sessionId, signal) {
      const schedule = ctx.get('schedule')
      if (!schedule?.catalog || !schedule?.edit) return { status: 'unavailable', changed: false }
      ready()
      const topic = getTopic(topicId)
      return {
        ...publicTopic(topic),
        ...await retargetReviewReminder(schedule, { cwd: workspace(topic), topicId, sessionId, signal }),
      }
    },
    async summary(topicId) {
      ready()
      const topic = getTopic(topicId)
      const view = (await readMapSnapshot(workspace(topic), new Date(), { includeSources: false }))?.view
      const stats = view?.stats
      return {
        ...publicTopic(topic),
        courseName: stats?.goal ?? null,
        mastered: stats?.mastered ?? 0,
        total: stats?.total ?? 0,
        due: stats?.due ?? 0,
        ...nextAction(view),
      }
    },
  }
}
