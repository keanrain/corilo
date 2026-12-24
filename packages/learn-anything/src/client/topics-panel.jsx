import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { BookOpen, Plus, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { STATS_KEY, errorLabel, onMapSaved } from './api.js'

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

function handleTopicFormKey(event, cancel) {
  if (event.nativeEvent.isComposing || event.keyCode === 229) {
    // Safari can report compositionend before the candidate-confirming Enter.
    if (event.key === 'Enter') event.preventDefault()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    cancel()
  }
}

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
    throw Object.assign(new Error(message || `HTTP ${response.status}`), { code, status: response.status })
  }
  return result.value
}

export function formatTopicError(error, t) {
  if (!error) return t('error.unavailable')
  const code = error.code
  const message = typeof error.message === 'string' ? error.message : ''
  if (
    code === 'DUPLICATE_TOPIC' || code === 'TOPIC_EXISTS' || code === 'ALREADY_EXISTS' || code === 'OCCUPIED' ||
    /already exists|already uses another workspace/i.test(message)
  ) {
    return t('topics.duplicateName')
  }
  if (code === 'NOT_FOUND' || code === 'TOPIC_NOT_FOUND') {
    return t('topics.notFound')
  }
  if (code === 'EMPTY_NAME' || code === 'EMPTY_TITLE') {
    return t('error.emptyTitle')
  }
  if (code === 'INVALID_NAME' || (code === 'INVALID_REQUEST' && /Topic name/i.test(message))) {
    return t('topics.invalidName')
  }
  if (code && KNOWN_API_ERRORS.has(code)) {
    return errorLabel(error, t)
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
      className="la-nav-badge la-overview"
      data-testid="learn-topics-badge"
      data-compact={!wide ? 'true' : undefined}
      title={label}
    >
      <span aria-hidden="true">{display}</span>
      <span className="sr-only">{label}</span>
    </span>
  )
}

function formatLastDecisionStatus(lastStatus, t) {
  if (!lastStatus || typeof lastStatus !== 'object') return ''
  const ms = Number.isFinite(lastStatus.latencyMs) ? Math.max(0, Math.round(lastStatus.latencyMs)) : 0
  switch (lastStatus.reason) {
    case 'ok': return t('topics.decisionsLastOk', { ms })
    case 'timeout': return t('topics.decisionsLastTimeout', { ms })
    case 'cooldown': return t('topics.decisionsLastCooldown')
    case 'rate_limit': return t('topics.decisionsLastRateLimit')
    case 'server_error': return t('topics.decisionsLastServerError')
    case 'invalid_response': return t('topics.decisionsLastInvalid')
    default: return t('topics.decisionsLastError')
  }
}

export function DecisionsSettingsCard({ t, fetcher = topicsRequest }) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [state, setState] = useState(null)
  const [enabled, setEnabled] = useState(false)
  const [includeRepo, setIncludeRepo] = useState(false)
  const [timeoutMs, setTimeoutMs] = useState('3000')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    fetcher('decisions/read', {}, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return
        setState(value)
        setEnabled(Boolean(value?.useDecisions))
        setIncludeRepo(Boolean(value?.decisionsIncludeRepoBlocks))
        setTimeoutMs(String(value?.decisionTimeoutMs ?? 3000))
      })
      .catch(err => {
        if (controller.signal.aborted) return
        setError(err?.code === 'DECISIONS_UNAVAILABLE' ? t('topics.decisionsUnavailable') : t('error.unavailable'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [fetcher, t])

  async function handleSave(event) {
    event.preventDefault()
    if (saving || loading) return
    const parsed = Number(timeoutMs)
    if (!Number.isSafeInteger(parsed) || parsed < 100 || parsed > 60_000) {
      setError(t('topics.decisionsTimeoutRange'))
      setSaved(false)
      return
    }
    setSaving(true)
    setError('')
    setSaved(false)
    try {
      const value = await fetcher('decisions/save', {
        useDecisions: enabled,
        decisionsIncludeRepoBlocks: includeRepo,
        decisionTimeoutMs: parsed,
      })
      setState(value)
      setEnabled(Boolean(value?.useDecisions))
      setIncludeRepo(Boolean(value?.decisionsIncludeRepoBlocks))
      setTimeoutMs(String(value?.decisionTimeoutMs ?? parsed))
      setSaved(true)
    } catch (err) {
      setError(err?.code === 'DECISIONS_UNAVAILABLE' ? t('topics.decisionsUnavailable') : t('error.unavailable'))
    } finally {
      setSaving(false)
    }
  }

  const lastLabel = formatLastDecisionStatus(state?.lastStatus, t)
  const statusTone = !state ? '' : state.active ? 'ok' : state.serviceAvailable ? '' : 'warn'
  const statusText = !state
    ? ''
    : state.active
      ? t('topics.decisionsActive')
      : state.serviceAvailable
        ? t('topics.decisionsOff')
        : t('topics.decisionsNoService')

  return (
    <form className="la-decisions-card" data-testid="decisions-settings-card" onSubmit={e => void handleSave(e)}>
      <div className="la-decisions-head">
        <h2>{t('topics.decisionsTitle')}</h2>
        <div className="la-decisions-badges">
          {statusText && <span className="la-decisions-status" data-tone={statusTone}>{statusText}</span>}
        </div>
      </div>
      <p className="la-decisions-hint">{t('topics.decisionsHint')}</p>
      {loading ? (
        <p className="la-decisions-meta" role="status">{t('topics.decisionsLoading')}</p>
      ) : (
        <>
          <label className="la-decisions-field">
            <input
              type="checkbox"
              data-testid="decisions-enabled-input"
              checked={enabled}
              disabled={saving}
              onChange={e => { setEnabled(e.target.checked); setSaved(false) }}
            />
            <span>{t('topics.decisionsEnable')}</span>
          </label>
          <label className="la-decisions-field">
            <input
              type="checkbox"
              data-testid="decisions-repo-input"
              checked={includeRepo}
              disabled={saving || !enabled}
              onChange={e => { setIncludeRepo(e.target.checked); setSaved(false) }}
            />
            <span>{t('topics.decisionsIncludeRepo')}</span>
          </label>
          <label className="la-decisions-field">
            <span>{t('topics.decisionsTimeout')}</span>
            <input
              type="number"
              data-testid="decisions-timeout-input"
              min={100}
              max={60000}
              step={100}
              value={timeoutMs}
              disabled={saving}
              onChange={e => { setTimeoutMs(e.target.value); setSaved(false) }}
            />
          </label>
          {lastLabel && <p className="la-decisions-meta" data-testid="decisions-last-status">{lastLabel}</p>}
          {error && <p className="la-topics-alert" role="alert">{error}</p>}
          <div className="la-decisions-actions">
            <button type="submit" className="la-primary" data-action="save-decisions-settings" disabled={saving || !state}>
              {saving ? t('topics.decisionsSaving') : t('topics.decisionsSave')}
            </button>
            {saved && <span className="la-decisions-saved" role="status">{t('topics.decisionsSaved')}</span>}
          </div>
        </>
      )}
    </form>
  )
}

export function TopicsPanel({ t, store, onEnterSession, initialData }) {
  const subscribe = store?.subscribe ?? NOOP_SUBSCRIBE
  const getSnapshot = store?.getSnapshot ?? getEmptySnapshot
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const tablistId = useId()

  const [filter, setFilter] = useState('all')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [creatingBusy, setCreatingBusy] = useState(false)
  const [renamingId, setRenamingId] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  // Keep each row locked for its own request and honor the latest navigation intent.
  const pendingRows = useRef(new Set())
  const [busyRows, setBusyRows] = useState(() => new Set())
  const lastOpen = useRef(0)
  function setRowBusy(id, pending) {
    if (pending) pendingRows.current.add(id)
    else pendingRows.current.delete(id)
    setBusyRows(new Set(pendingRows.current))
  }
  useEffect(() => () => { lastOpen.current++ }, [])
  const [actionError, setActionError] = useState('')
  const [localData, setLocalData] = useState(null)
  const [localLoading, setLocalLoading] = useState(false)
  const newInputRef = useRef(null)
  const tabRefs = useRef([])
  const createReqRef = useRef(null)
  const openReqMapRef = useRef(new Map())

  useEffect(() => {
    if (!store) return undefined
    if (typeof store.refresh === 'function') void store.refresh()
    else void store.ensureLoaded?.()
    return undefined
  }, [store])

  const storeData = snap
    ? ('data' in snap ? snap.data : (Array.isArray(snap.topics) ? snap : null))
    : null
  const data = storeData ?? localData ?? initialData ?? null
  const loading = Boolean(snap?.loading) || localLoading || (Boolean(store) && !data && !snap?.loaded && !snap?.error)
  const topics = Array.isArray(data?.topics) ? data.topics : EMPTY_TOPICS
  const busy = creatingBusy || busyRows.size > 0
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
    createReqRef.current = null
    setActionError('')
    setRenamingId(null)
    setCreating(true)
    setTimeout(() => newInputRef.current?.focus?.(), 0)
  }

  function cancelCreate() {
    if (creatingBusy) return
    createReqRef.current = null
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
    const requestId = createReqRef.current ?? (createReqRef.current = nextRequestId())
    try {
      const res = await topicsRequest('topics/create', {
        name: trimmed,
        open: true,
        requestId,
      })
      createReqRef.current = null
      setNewName('')
      setCreating(false)
      if (res?.sessionId) {
        onEnterSession?.(res.sessionId, { topicId: res.topicId, mode: 'resume', created: res.created })
        void reloadTopics().catch(() => {})
      } else {
        await reloadTopics()
      }
    } catch (err) {
      if (err?.status >= 400 && err?.status < 500) createReqRef.current = null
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
    if (pendingRows.current.has(renamingId)) return
    setRenamingId(null)
    setRenameValue('')
    setActionError('')
  }

  async function handleRenameSubmit(event, topic) {
    event.preventDefault()
    const trimmed = renameValue.trim()
    if (!trimmed || pendingRows.current.has(topic.topicId)) return
    setRowBusy(topic.topicId, true)
    setActionError('')
    try {
      await topicsRequest('topics/rename', {
        topicId: topic.topicId,
        name: trimmed,
      })
      setRenamingId(current => current === topic.topicId ? null : current)
      await reloadTopics()
    } catch (err) {
      setActionError(formatTopicError(err, t))
    } finally {
      setRowBusy(topic.topicId, false)
    }
  }

  async function handleOpenTopic(topic, mode) {
    if (pendingRows.current.has(topic.topicId) || topic.error || creatingBusy) return
    const intent = ++lastOpen.current
    setRowBusy(topic.topicId, true)
    setActionError('')
    const reqKey = `${topic.topicId}:${mode}`
    const requestId = openReqMapRef.current.get(reqKey) ?? nextRequestId()
    openReqMapRef.current.set(reqKey, requestId)
    try {
      const res = await topicsRequest('topics/open', {
        topicId: topic.topicId,
        mode,
        requestId,
      })
      openReqMapRef.current.delete(reqKey)
      if (intent !== lastOpen.current) return
      if (res?.sessionId) {
        onEnterSession?.(res.sessionId, { topicId: topic.topicId, mode })
        void reloadTopics().catch(() => {})
      } else {
        await reloadTopics()
      }
    } catch (err) {
      if ((err?.status >= 400 && err?.status < 500) || err?.code === 'SESSION_UNAVAILABLE') {
        openReqMapRef.current.delete(reqKey)
      }
      if (intent === lastOpen.current) setActionError(formatTopicError(err, t))
    } finally {
      setRowBusy(topic.topicId, false)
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

  function handleFilterKeyDown(event, index) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    let nextIndex = -1
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % FILTERS.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + FILTERS.length) % FILTERS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = FILTERS.length - 1
    if (nextIndex < 0) return
    event.preventDefault()
    setFilter(FILTERS[nextIndex].key)
    tabRefs.current[nextIndex]?.focus?.()
  }

  return (
    <section className="la-topics-panel la-overview" aria-label={t('topics.heading')}>
      <header className="la-topics-head">
        <h1>{t('topics.heading')}</h1>
        <div className="la-topics-head-actions">
          <button
            type="button"
            className="la-primary"
            data-action="new-topic"
            disabled={creatingBusy}
            onClick={openCreateForm}
          >
            <Plus size={15} aria-hidden="true" />
            {t('topics.newBtn')}
          </button>
          <button
            type="button"
            className="la-icon"
            data-action="toggle-decisions-settings"
            aria-label={t('topics.decisionsToggle')}
            aria-expanded={settingsOpen}
            title={t('topics.decisionsToggle')}
            onClick={() => setSettingsOpen(open => !open)}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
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

      {settingsOpen && <DecisionsSettingsCard t={t} />}

      {creating && (
        <form
          className="la-topics-create"
          onSubmit={e => void handleCreateSubmit(e)}
          onKeyDown={e => handleTopicFormKey(e, cancelCreate)}
        >
          <input
            ref={newInputRef}
            type="text"
            data-testid="new-topic-input"
            disabled={creatingBusy}
            value={newName}
            onChange={e => {
              createReqRef.current = null
              setNewName(e.target.value)
            }}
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
            disabled={creatingBusy}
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
        {FILTERS.map(({ key, labelKey }, index) => (
          <button
            key={key}
            ref={el => { tabRefs.current[index] = el }}
            id={`${tablistId}-tab-${key}`}
            type="button"
            role="tab"
            data-filter={key}
            aria-controls={`${tablistId}-panel`}
            aria-selected={filter === key}
            tabIndex={filter === key ? 0 : -1}
            onKeyDown={e => handleFilterKeyDown(e, index)}
            onClick={() => setFilter(key)}
          >
            <span>{t(labelKey)}</span>
            <span className="la-topics-count">{counts[key]}</span>
          </button>
        ))}
      </div>

      <div
        id={`${tablistId}-panel`}
        className="la-topics-list"
        role="tabpanel"
        aria-labelledby={`${tablistId}-tab-${filter}`}
      >
        {!data && loading ? (
          <p className="la-topics-empty" role="status">{t('topics.loading')}</p>
        ) : !data && !loading && snap?.error ? (
          <div className="la-topics-empty">
            <p>{formatTopicError(snap.error, t)}</p>
            <button
              type="button"
              data-action="retry-topics"
              onClick={() => void handleRefresh()}
            >
              {t('topics.refresh')}
            </button>
          </div>
        ) : filteredTopics.length === 0 ? (
          <div className="la-topics-empty">
            <BookOpen size={24} strokeWidth={1.6} aria-hidden="true" />
            <p>{topics.length === 0 ? t('topics.emptyAll') : t('topics.emptyFiltered')}</p>
            {topics.length === 0 ? (
              !creating && (
                <button
                  type="button"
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
                      onKeyDown={e => handleTopicFormKey(e, cancelRename)}
                    >
                      <input
                        type="text"
                        data-testid="rename-topic-input"
                        value={renameValue}
                        disabled={busyRows.has(topic.topicId)}
                        onChange={e => setRenameValue(e.target.value)}
                        aria-label={t('topics.renameLabel')}
                        maxLength={120}
                        autoFocus
                      />
                      <button
                        type="submit"
                        className="la-primary"
                        data-action="save-rename"
                        disabled={busyRows.has(topic.topicId) || !renameValue.trim()}
                      >
                        {t('notes.saveBtn')}
                      </button>
                      <button
                        type="button"
                        data-action="cancel-rename"
                        disabled={busyRows.has(topic.topicId)}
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
                    data-action="open-topic"
                    disabled={creatingBusy || busyRows.has(topic.topicId) || Boolean(topic.error)}
                    onClick={() => void handleOpenTopic(topic, 'resume')}
                  >
                    {topic.next?.kind === 'review' ? t('topics.reviewBtn') : t('topics.enterBtn')}
                  </button>
                  <button
                    type="button"
                    data-action="fresh-topic"
                    disabled={creatingBusy || busyRows.has(topic.topicId) || Boolean(topic.error)}
                    onClick={() => void handleOpenTopic(topic, 'fresh')}
                  >
                    {t('topics.freshBtn')}
                  </button>
                  <button
                    type="button"
                    data-action="rename-topic"
                    disabled={creatingBusy || busyRows.has(topic.topicId)}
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

function statsSignature(stats) {
  if (!stats || typeof stats !== 'object') return ''
  return `${Number(stats.due ?? 0)}:${Number(stats.mastered ?? 0)}:${Number(stats.total ?? 0)}:${stats.goal ?? ''}:${stats.current?.id ?? ''}:${stats.resume?.kpId ?? ''}`
}

function listStatsSignature(sessionsService) {
  const projMap = sessionsService?.list?.getSnapshot?.()?.projectionsBySession
  if (!projMap || typeof projMap !== 'object') return null
  const parts = []
  for (const id of Object.keys(projMap).sort()) {
    const sig = statsSignature(projMap[id]?.values?.[STATS_KEY])
    if (sig) parts.push(`${id}=${sig}`)
  }
  return parts.join('|')
}

export function registerTopicsPanel(ctx, { slot, t, store: customStore } = {}) {
  const store = customStore ?? createTopicsStore()
  let uiWorkspaceRef = null
  let sidebarRightRef = null
  let sessionsRef = null
  let refreshTimer = null
  let disposed = false

  const optionalService = key => (typeof ctx?.get === 'function' ? (ctx.get(key) ?? null) : (ctx?.[key] ?? null))
  const getUiWorkspace = () => uiWorkspaceRef ?? optionalService('uiWorkspace')
  const getSidebarRight = () => sidebarRightRef ?? optionalService('sidebarRight')
  const getSessions = () => sessionsRef ?? optionalService('sessions')

  function scheduleRefresh() {
    const snap = store.getSnapshot()
    if (disposed || (!snap.loaded && !snap.loading)) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (refreshTimer !== null) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      if (!disposed) void store.refresh(true)
    }, 60)
  }

  let offMounted = null
  let offBoundStats = null
  let offList = null
  let boundSession = null
  let boundStatsSig = ''
  let listSig = null

  function detachSessionWatchers() {
    offMounted?.()
    offMounted = null
    offBoundStats?.()
    offBoundStats = null
    offList?.()
    offList = null
    boundSession = null
    boundStatsSig = ''
    listSig = null
  }

  function syncBoundSessionWatcher() {
    const sessions = getSessions()
    const mountedId = getSidebarRight()?.mounted?.getSnapshot?.() ?? null
    const nextSession = (mountedId && sessions?.binding?.(mountedId)?.session) || null
    if (nextSession === boundSession) return
    offBoundStats?.()
    offBoundStats = null
    boundSession = nextSession
    if (!nextSession) {
      boundStatsSig = ''
      return
    }
    const face = nextSession.projections?.faceOf?.(STATS_KEY)
    boundStatsSig = statsSignature(face?.getSnapshot?.())
    const unsub = face?.subscribe?.(() => {
      const nextSig = statsSignature(face?.getSnapshot?.())
      if (nextSig !== boundStatsSig) {
        boundStatsSig = nextSig
        scheduleRefresh()
      }
    })
    if (typeof unsub === 'function') offBoundStats = unsub
  }

  function syncServiceWatchers() {
    if (disposed) return
    const sidebarRight = getSidebarRight()
    if (!offMounted && typeof sidebarRight?.mounted?.subscribe === 'function') {
      offMounted = sidebarRight.mounted.subscribe(() => syncBoundSessionWatcher())
    }
    const sessions = getSessions()
    if (!offList && typeof sessions?.list?.subscribe === 'function') {
      listSig = listStatsSignature(sessions)
      offList = sessions.list.subscribe(() => {
        syncBoundSessionWatcher()
        const nextListSig = listStatsSignature(sessions)
        if (nextListSig !== null && listSig !== null && nextListSig !== listSig) {
          listSig = nextListSig
          scheduleRefresh()
        } else {
          listSig = nextListSig
        }
      })
    }
    syncBoundSessionWatcher()
  }

  ctx?.effect?.(() => {
    const offMap = onMapSaved(null, scheduleRefresh)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') scheduleRefresh()
    }
    const onFocus = () => scheduleRefresh()
    const hasDoc = typeof document !== 'undefined' && typeof document.addEventListener === 'function'
    const hasWin = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    if (hasDoc) document.addEventListener('visibilitychange', onVisibility)
    if (hasWin) window.addEventListener('focus', onFocus)
    syncServiceWatchers()

    return () => {
      disposed = true
      if (refreshTimer !== null) {
        clearTimeout(refreshTimer)
        refreshTimer = null
      }
      offMap()
      if (hasDoc) document.removeEventListener('visibilitychange', onVisibility)
      if (hasWin) window.removeEventListener('focus', onFocus)
      detachSessionWatchers()
      if (!customStore) store.dispose?.()
    }
  })

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['uiWorkspace'], scope => {
      scope?.effect?.(() => {
        const svc = scope.uiWorkspace
        uiWorkspaceRef = svc
        return () => {
          if (uiWorkspaceRef === svc) uiWorkspaceRef = null
        }
      })
    })
    ctx.inject(['sidebarRight'], scope => {
      scope?.effect?.(() => {
        const svc = scope.sidebarRight
        sidebarRightRef = svc
        syncServiceWatchers()
        return () => {
          if (sidebarRightRef === svc) {
            sidebarRightRef = null
            offMounted?.()
            offMounted = null
            syncBoundSessionWatcher()
          }
        }
      })
    })
    ctx.inject(['sessions'], scope => {
      scope?.effect?.(() => {
        const svc = scope.sessions
        sessionsRef = svc
        syncServiceWatchers()
        return () => {
          if (sessionsRef === svc) {
            sessionsRef = null
            offList?.()
            offList = null
            syncBoundSessionWatcher()
          }
        }
      })
    })
  }

  function onEnterSession(sessionId) {
    // Let the host restore this session’s sidebar, including its collapsed state.
    if (sessionId && !disposed) getUiWorkspace()?.openSession?.(sessionId)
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
