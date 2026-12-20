import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { BookOpen, Plus, RefreshCw } from 'lucide-react'
import { errorLabel } from './api.js'

export const TOPICS_PANEL_ID = 'corilo-learn-topics'

const EMPTY_TOPICS = Object.freeze([])
const EMPTY_SNAPSHOT = Object.freeze({
  data: null,
  dueTopics: 0,
  dueTotal: 0,
  topics: EMPTY_TOPICS,
  loading: false,
  loaded: false,
  error: null,
})
const NOOP_SUBSCRIBE = () => () => {}
const getEmptySnapshot = () => EMPTY_SNAPSHOT

const FILTERS = [
  { key: 'all', labelKey: 'topics.filterAll' },
  { key: 'review', labelKey: 'topics.filterReview' },
  { key: 'continue', labelKey: 'topics.filterContinue' },
  { key: 'plan', labelKey: 'topics.filterPlan' },
  { key: 'complete', labelKey: 'topics.filterComplete' },
]

const KNOWN_API_ERRORS = new Set([
  'MIGRATION_REQUIRED',
  'REVISION_CONFLICT',
  'NOTE_LIMIT_EXCEEDED',
  'MAP_LIMIT_EXCEEDED',
  'PAYLOAD_TOO_LARGE',
  'FORBIDDEN_SESSION',
  'EMPTY_TITLE',
])

function nextRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export async function topicsRequest(action, body = {}, signal) {
  const response = await fetch('/api/learn-anything/' + action, {
    method: 'POST',
    credentials: 'same-origin',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  let result = null
  try {
    result = await response.json()
  } catch {
    result = null
  }
  if (!response.ok || !result?.ok) {
    const { message, code } = result?.error ?? {}
    throw Object.assign(new Error(message || `HTTP ${response.status}`), { code })
  }
  return result.value
}

function formatTopicError(error, t) {
  if (!error) return t('error.unavailable')
  const code = error.code
  if (code === 'DUPLICATE_TOPIC' || code === 'TOPIC_EXISTS' || code === 'ALREADY_EXISTS' || code === 'OCCUPIED') {
    return t('topics.duplicateName')
  }
  if (code === 'NOT_FOUND' || code === 'TOPIC_NOT_FOUND') {
    return t('topics.notFound')
  }
  if (code === 'EMPTY_NAME' || code === 'INVALID_NAME') {
    return t('error.emptyTitle')
  }
  if (code && KNOWN_API_ERRORS.has(code)) {
    return errorLabel(error, t)
  }
  if (typeof error.message === 'string' && error.message.trim() && !/^HTTP \d+$/.test(error.message)) {
    return error.message
  }
  return t('error.unavailable')
}

export function createTopicsStore(fetcher = topicsRequest) {
  const listeners = new Set()
  let inFlight = null
  let controller = null
  let reqSeq = 0
  let snapshot = EMPTY_SNAPSHOT

  function emit(next) {
    snapshot = Object.freeze(next)
    for (const listener of [...listeners]) listener()
  }

  function refresh(options) {
    const force = options === true || options?.force === true
    if (inFlight && !force) return inFlight
    if (controller) controller.abort()
    const abort = new AbortController()
    controller = abort
    const seq = ++reqSeq
    emit({
      ...snapshot,
      loading: true,
      error: null,
    })
    const promise = Promise.resolve()
      .then(() => fetcher('topics/list', {}, abort.signal))
      .then(value => {
        if (seq !== reqSeq || abort.signal.aborted) return snapshot.data
        const normalized = {
          dueTopics: Number(value?.dueTopics ?? 0),
          dueTotal: Number(value?.dueTotal ?? 0),
          topics: Array.isArray(value?.topics) ? value.topics : EMPTY_TOPICS,
        }
        emit({
          data: normalized,
          dueTopics: normalized.dueTopics,
          dueTotal: normalized.dueTotal,
          topics: normalized.topics,
          loading: false,
          loaded: true,
          error: null,
        })
        return normalized
      })
      .catch(err => {
        if (seq !== reqSeq || abort.signal.aborted) return snapshot.data
        emit({
          ...snapshot,
          loading: false,
          loaded: true,
          error: err,
        })
        return snapshot.data
      })
      .finally(() => {
        if (inFlight === promise) inFlight = null
        if (controller === abort) controller = null
      })
    inFlight = promise
    return promise
  }

  function ensureLoaded() {
    if (snapshot.loaded) return Promise.resolve(snapshot.data)
    return refresh()
  }

  function dispose() {
    reqSeq += 1
    if (controller) {
      controller.abort()
      controller = null
    }
    inFlight = null
    listeners.clear()
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      if (typeof listener !== 'function') return NOOP_SUBSCRIBE()
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    refresh,
    ensureLoaded,
    dispose,
  }
}

function topicStatusLabel(topic, t) {
  if (topic.error === 'MIGRATION_REQUIRED') return t('topics.statusMigration')
  if (topic.error) return t('topics.statusUnavailable')
  switch (topic.next?.kind) {
    case 'review':
      return t('topics.statusReview')
    case 'continue':
      return t('topics.statusContinue')
    case 'complete':
      return t('topics.statusComplete')
    default:
      return t('topics.statusPlan')
  }
}

function topicHintText(topic, t) {
  if (topic.next?.kind === 'continue' && topic.next.title) {
    return t('topics.nextPoint', { title: topic.next.title })
  }
  if (topic.next?.kind === 'review' && topic.resume?.title) {
    return t('topics.resumePoint', { title: topic.resume.title })
  }
  if ((topic.next?.kind || 'plan') === 'plan') {
    return t('topics.unplannedHint')
  }
  if (topic.next?.kind === 'complete') {
    return t('topics.completedHint')
  }
  return ''
}

export function TopicsNavIcon() {
  return (
    <span data-testid="learn-topics-nav-icon" style={{ display: 'inline-flex' }}>
      <BookOpen size={18} strokeWidth={1.8} aria-hidden="true" />
    </span>
  )
}

export function TopicsTrailingBadge({ wide, t, store }) {
  const subscribe = store?.subscribe ?? NOOP_SUBSCRIBE
  const getSnapshot = store?.getSnapshot ?? getEmptySnapshot
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    void store?.ensureLoaded?.()
  }, [store])

  const dueTopics = Number(snap?.data?.dueTopics ?? snap?.dueTopics ?? 0)
  if (!dueTopics || dueTopics <= 0) return null

  const count = dueTopics
  const display = !wide
    ? (count > 9 ? '9+' : String(count))
    : (count > 99 ? '99+' : String(count))
  const label = t('topics.badgeDue', { count })

  return (
    <span
      className="la-nav-badge"
      data-testid="learn-topics-badge"
      data-compact={!wide ? 'true' : undefined}
      title={label}
    >
      <span aria-hidden="true">{display}</span>
      <span className="sr-only">{label}</span>
    </span>
  )
}

export function TopicsPanel({ t, store, onEnterSession, initialData }) {
  const subscribe = store?.subscribe ?? NOOP_SUBSCRIBE
  const getSnapshot = store?.getSnapshot ?? getEmptySnapshot
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  const [filter, setFilter] = useState('all')
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [creatingBusy, setCreatingBusy] = useState(false)
  const [renamingId, setRenamingId] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const [busyId, setBusyId] = useState(null)
  const [actionError, setActionError] = useState('')
  const [localData, setLocalData] = useState(null)
  const [localLoading, setLocalLoading] = useState(false)
  const newInputRef = useRef(null)

  useEffect(() => {
    if (!store) return undefined
    if (typeof store.refresh === 'function') void store.refresh()
    else void store.ensureLoaded?.()
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const onVisibility = () => {
        if (document.visibilityState === 'visible') {
          if (typeof store.refresh === 'function') void store.refresh()
          else void store.ensureLoaded?.()
        }
      }
      document.addEventListener('visibilitychange', onVisibility)
      return () => document.removeEventListener('visibilitychange', onVisibility)
    }
    return undefined
  }, [store])

  const storeData = snap
    ? ('data' in snap ? snap.data : (Array.isArray(snap.topics) ? snap : null))
    : null
  const data = storeData ?? localData ?? initialData ?? null
  const loading = Boolean(snap?.loading) || localLoading || (Boolean(store) && !data && !snap?.loaded && !snap?.error)
  const topics = Array.isArray(data?.topics) ? data.topics : EMPTY_TOPICS
  const busy = creatingBusy || Boolean(busyId)
  const alertMessage = actionError || (snap?.error ? formatTopicError(snap.error, t) : '')

  const counts = {
    all: topics.length,
    review: 0,
    continue: 0,
    plan: 0,
    complete: 0,
  }
  for (const item of topics) {
    if (item.error) continue
    const kind = item.next?.kind || 'plan'
    if (kind === 'review' || kind === 'continue' || kind === 'plan' || kind === 'complete') {
      counts[kind] += 1
    }
  }

  const filteredTopics = filter === 'all'
    ? topics
    : topics.filter(item => !item.error && (item.next?.kind || 'plan') === filter)

  async function reloadTopics() {
    if (typeof store?.refresh === 'function') {
      await store.refresh(true)
      return
    }
    setLocalLoading(true)
    try {
      const fresh = await topicsRequest('topics/list', {})
      setLocalData(fresh)
    } finally {
      setLocalLoading(false)
    }
  }

  function openCreateForm() {
    setActionError('')
    setRenamingId(null)
    setCreating(true)
    setTimeout(() => newInputRef.current?.focus?.(), 0)
  }

  function cancelCreate() {
    if (creatingBusy) return
    setCreating(false)
    setNewName('')
    setActionError('')
  }

  async function handleCreateSubmit(event) {
    event.preventDefault()
    const trimmed = newName.trim()
    if (!trimmed || busy) return
    setCreatingBusy(true)
    setActionError('')
    try {
      const res = await topicsRequest('topics/create', {
        name: trimmed,
        open: true,
        requestId: nextRequestId(),
      })
      setNewName('')
      setCreating(false)
      await reloadTopics()
      if (res?.sessionId) {
        onEnterSession?.(res.sessionId, { topicId: res.topicId, mode: 'resume', created: res.created })
      }
    } catch (err) {
      setActionError(formatTopicError(err, t))
    } finally {
      setCreatingBusy(false)
    }
  }

  function startRename(topic) {
    setActionError('')
    setCreating(false)
    setRenamingId(topic.topicId)
    setRenameValue(topic.name || '')
  }

  function cancelRename() {
    if (busyId && busyId === renamingId) return
    setRenamingId(null)
    setRenameValue('')
    setActionError('')
  }

  async function handleRenameSubmit(event, topic) {
    event.preventDefault()
    const trimmed = renameValue.trim()
    if (!trimmed || busyId === topic.topicId) return
    setBusyId(topic.topicId)
    setActionError('')
    try {
      await topicsRequest('topics/rename', {
        topicId: topic.topicId,
        name: trimmed,
      })
      setRenamingId(null)
      setRenameValue('')
      await reloadTopics()
    } catch (err) {
      setActionError(formatTopicError(err, t))
    } finally {
      setBusyId(null)
    }
  }

  async function handleOpenTopic(topic, mode) {
    if (busyId === topic.topicId || topic.error) return
    setBusyId(topic.topicId)
    setActionError('')
    try {
      const res = await topicsRequest('topics/open', {
        topicId: topic.topicId,
        mode,
        requestId: nextRequestId(),
      })
      await reloadTopics()
      if (res?.sessionId) {
        onEnterSession?.(res.sessionId, { topicId: topic.topicId, mode })
      }
    } catch (err) {
      setActionError(formatTopicError(err, t))
    } finally {
      setBusyId(null)
    }
  }

  async function handleRefresh() {
    if (loading) return
    setActionError('')
    try {
      await reloadTopics()
    } catch (err) {
      setActionError(formatTopicError(err, t))
    }
  }

  return (
    <section className="la-topics-panel" aria-label={t('topics.heading')}>
      <header className="la-topics-head">
        <h1>{t('topics.heading')}</h1>
        <div className="la-topics-head-actions">
          <button
            type="button"
            className="la-primary"
            data-action="new-topic"
            onClick={openCreateForm}
          >
            <Plus size={15} aria-hidden="true" />
            {t('topics.newBtn')}
          </button>
          <button
            type="button"
            className="la-icon"
            data-action="refresh-topics"
            aria-label={t('topics.refresh')}
            title={t('topics.refresh')}
            disabled={loading}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      {creating && (
        <form
          className="la-topics-create"
          onSubmit={e => void handleCreateSubmit(e)}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.preventDefault()
              cancelCreate()
            }
          }}
        >
          <input
            ref={newInputRef}
            type="text"
            data-testid="new-topic-input"
            value={newName}
            onChange={e => setNewName(e.target.value)}
            placeholder={t('topics.newPlaceholder')}
            aria-label={t('topics.newLabel')}
            maxLength={120}
            autoFocus
          />
          <button
            type="submit"
            className="la-primary"
            data-action="create-topic"
            disabled={busy || !newName.trim()}
          >
            {t('topics.createStartBtn')}
          </button>
          <button
            type="button"
            data-action="cancel-new-topic"
            onClick={cancelCreate}
          >
            {t('send.cancel')}
          </button>
        </form>
      )}

      {alertMessage && (
        <p className="la-topics-alert" role="alert">{alertMessage}</p>
      )}

      <div className="la-topics-filters" role="tablist" aria-label={t('topics.filterLabel')}>
        {FILTERS.map(({ key, labelKey }) => (
          <button
            key={key}
            type="button"
            role="tab"
            data-filter={key}
            aria-selected={filter === key}
            onClick={() => setFilter(key)}
          >
            <span>{t(labelKey)}</span>
            <span className="la-topics-count">{counts[key]}</span>
          </button>
        ))}
      </div>

      <div className="la-topics-list">
        {!data && loading ? (
          <p className="la-topics-empty" role="status">{t('topics.loading')}</p>
        ) : filteredTopics.length === 0 ? (
          <div className="la-topics-empty">
            <BookOpen size={24} strokeWidth={1.6} aria-hidden="true" />
            <p>{topics.length === 0 ? t('topics.emptyAll') : t('topics.emptyFiltered')}</p>
            {topics.length === 0 ? (
              !creating && (
                <button
                  type="button"
                  className="la-primary"
                  data-action="empty-new-topic"
                  onClick={openCreateForm}
                >
                  <Plus size={15} aria-hidden="true" />
                  {t('topics.newBtn')}
                </button>
              )
            ) : (
              <button
                type="button"
                data-action="reset-filter"
                onClick={() => setFilter('all')}
              >
                {t('topics.showAllBtn')}
              </button>
            )}
          </div>
        ) : (
          filteredTopics.map(topic => {
            const status = topic.error ? 'error' : (topic.next?.kind || 'plan')
            const isRenaming = renamingId === topic.topicId
            const showCourseName = Boolean(
              !topic.error && topic.courseName && topic.courseName.trim() && topic.courseName.trim() !== topic.name,
            )
            const hint = !topic.error ? topicHintText(topic, t) : ''

            return (
              <article
                key={topic.topicId}
                className="la-topic-row"
                data-topic-id={topic.topicId}
                data-topic-status={status}
              >
                <div className="la-topic-main">
                  {isRenaming ? (
                    <form
                      className="la-topic-rename"
                      onSubmit={e => void handleRenameSubmit(e, topic)}
                      onKeyDown={e => {
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          cancelRename()
                        }
                      }}
                    >
                      <input
                        type="text"
                        data-testid="rename-topic-input"
                        value={renameValue}
                        onChange={e => setRenameValue(e.target.value)}
                        aria-label={t('topics.renameLabel')}
                        maxLength={120}
                        autoFocus
                      />
                      <button
                        type="submit"
                        className="la-primary"
                        data-action="save-rename"
                        disabled={busyId === topic.topicId || !renameValue.trim()}
                      >
                        {t('notes.saveBtn')}
                      </button>
                      <button
                        type="button"
                        data-action="cancel-rename"
                        onClick={cancelRename}
                      >
                        {t('send.cancel')}
                      </button>
                    </form>
                  ) : (
                    <div className="la-topic-head">
                      <h2>{topic.name}</h2>
                      <span className="la-topic-badge" data-status={status}>
                        {topicStatusLabel(topic, t)}
                      </span>
                    </div>
                  )}

                  {topic.error === 'MIGRATION_REQUIRED' ? (
                    <p className="la-topic-error">{t('error.migrationRequired')}</p>
                  ) : topic.error ? (
                    <p className="la-topic-error">{t('error.unavailable')}</p>
                  ) : (
                    <>
                      {showCourseName && (
                        <p className="la-topic-course">{topic.courseName}</p>
                      )}
                      <div className="la-topic-meta">
                        {topic.total > 0 && (
                          <span className="la-topic-chip">
                            {t('tab.statusSummary', { mastered: topic.mastered, total: topic.total })}
                          </span>
                        )}
                        {topic.due > 0 && (
                          <span className="la-topic-chip" data-due="true">
                            {t('chip.dueLabel', { due: topic.due })}
                          </span>
                        )}
                        {hint && <span className="la-topic-hint">{hint}</span>}
                      </div>
                    </>
                  )}
                </div>

                <div className="la-topic-actions">
                  <button
                    type="button"
                    className="la-primary"
                    data-action="open-topic"
                    disabled={busyId === topic.topicId || Boolean(topic.error)}
                    onClick={() => void handleOpenTopic(topic, 'resume')}
                  >
                    {topic.next?.kind === 'review' ? t('map.reviewNowBtn') : t('topics.enterBtn')}
                  </button>
                  <button
                    type="button"
                    data-action="fresh-topic"
                    disabled={busyId === topic.topicId || Boolean(topic.error)}
                    onClick={() => void handleOpenTopic(topic, 'fresh')}
                  >
                    {t('topics.freshBtn')}
                  </button>
                  <button
                    type="button"
                    data-action="rename-topic"
                    disabled={busyId === topic.topicId}
                    onClick={() => startRename(topic)}
                  >
                    {t('topics.renameBtn')}
                  </button>
                </div>
              </article>
            )
          })
        )}
      </div>
    </section>
  )
}

export function registerTopicsPanel(ctx, { slot, t, rightTabId = 'corilo-learn' }) {
  const store = createTopicsStore()
  let uiWorkspaceRef = null
  let sidebarRightRef = null
  let cancelPendingOpen = () => {}

  ctx?.effect?.(() => () => {
    cancelPendingOpen()
    cancelPendingOpen = () => {}
    store.dispose()
  })

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['uiWorkspace'], scope => {
      scope?.effect?.(() => {
        uiWorkspaceRef = scope.uiWorkspace
        return () => {
          if (uiWorkspaceRef === scope.uiWorkspace) uiWorkspaceRef = null
        }
      })
    })
    ctx.inject(['sidebarRight'], scope => {
      scope?.effect?.(() => {
        sidebarRightRef = scope.sidebarRight
        return () => {
          if (sidebarRightRef === scope.sidebarRight) sidebarRightRef = null
        }
      })
    })
  }

  const getUiWorkspace = () => uiWorkspaceRef ?? ctx?.uiWorkspace ?? ctx?.get?.('uiWorkspace') ?? null
  const getSidebarRight = () => sidebarRightRef ?? ctx?.sidebarRight ?? ctx?.get?.('sidebarRight') ?? null

  function onEnterSession(sessionId) {
    if (!sessionId) return
    cancelPendingOpen()
    cancelPendingOpen = () => {}
    getUiWorkspace()?.openSession?.(sessionId)

    if (!rightTabId) return
    const tryOpenMap = () => {
      const sidebarRight = getSidebarRight()
      if (!sidebarRight) return false
      if (sidebarRight.mounted?.getSnapshot?.() === sessionId) {
        sidebarRight.openTab?.(rightTabId, { params: { view: 'map' } })
        return true
      }
      return false
    }
    if (tryOpenMap()) return

    let attempts = 0
    let timer = null
    const finish = () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    }
    const tick = () => {
      timer = null
      if (tryOpenMap()) {
        finish()
        return
      }
      attempts += 1
      if (attempts >= 20) {
        const sidebarRight = getSidebarRight()
        if (typeof sidebarRight?.openTabIn === 'function') {
          try {
            sidebarRight.openTabIn(sessionId, rightTabId, { params: { view: 'map' } })
          } catch {}
        }
        finish()
        return
      }
      timer = setTimeout(tick, 40)
    }
    timer = setTimeout(tick, 40)
    cancelPendingOpen = finish
  }

  slot(
    'sidebar.panellist',
    { id: TOPICS_PANEL_ID, order: 7, label: () => t('topics.navTitle') },
    TopicsNavIcon,
  )
  slot(
    'sidebar.panellist.trailing',
    { id: TOPICS_PANEL_ID },
    props => <TopicsTrailingBadge wide={props.wide} t={props.t || t} store={store} />,
  )
  slot(
    'main',
    { key: TOPICS_PANEL_ID, inject: () => ({}) },
    props => <TopicsPanel t={props.t || t} store={store} onEnterSession={onEnterSession} />,
  )

  return { store, onEnterSession }
}
