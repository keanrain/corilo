import React from 'react'
import { BookOpen, RotateCcw } from 'lucide-react'
import { STATS_KEY, onMapSaved } from './api.js'
import { fetchSharedStatus } from './chip.jsx'
import { isTutorSessionId } from './native-integrations.jsx'
import { dispatchSessionPrompt } from './action-cards.jsx'

export const ISLAND_ACTIVITY_ID = 'corilo-learn-island'

const EMPTY_ITEMS = Object.freeze([])
const NOOP_SUBSCRIBE = () => () => {}

function formatFallback(template, vars) {
  if (typeof template !== 'string' || !vars) return template
  return template.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : match))
}

function translate(t, key, vars, fallbackText) {
  if (typeof t === 'function') {
    const value = t(key, vars)
    if (typeof value === 'string' && value && value !== key) return value
  }
  return formatFallback(fallbackText, vars)
}

export function openLearnTab(ctx, sessionId, tabId, params = { view: 'map' }) {
  if (!tabId) return false
  try {
    const sidebarRight = ctx?.get?.('sidebarRight')
    if (!sidebarRight) return false
    const mounted = sidebarRight.mounted?.getSnapshot?.()
    if (mounted && mounted !== sessionId) {
      if (typeof sidebarRight.openTabIn === 'function') {
        sidebarRight.openTabIn(sessionId, tabId, { params })
        return true
      }
      return false
    }
    if (typeof sidebarRight.openTab === 'function') {
      sidebarRight.openTab(tabId, { params })
      return true
    }
  } catch {}
  return false
}

export function resumePromptParams(stats) {
  if (!stats?.resume?.kpId) return null
  return {
    key: 'prompt.resumeContinue',
    fallback: '[Learn] Please pick up where I left off. Let me try first.',
  }
}

export function buildLearningIslandItems({ stats, t, onOpenMap, onReview }) {
  if (!stats) return []
  const items = []

  if (stats.current || stats.resume) {
    const resumeTitle = translate(t, 'island.resumeTitle', undefined, 'Pick up where you left off')
    const currentTitle = stats.current?.title || resumeTitle
    const scenario = (stats.resume?.nextStep?.trim() || stats.resume?.headline?.trim() || '')
    items.push({
      id: 'current-learning',
      status: stats.resume ? 'waiting' : 'inactive',
      text: stats.current
        ? translate(t, 'island.learning', { title: stats.current.title }, `Learning: ${stats.current.title}`)
        : resumeTitle,
      time: null,
      action: onOpenMap ? { kind: 'goto', onClick: onOpenMap } : undefined,
      details: {
        title: currentTitle,
        ...(scenario ? { description: [scenario] } : {}),
      },
    })
  }

  if (stats.due > 0) {
    const refreshTitle = translate(t, 'island.refreshReady', undefined, 'Ready for a quick refresh')
    const refreshHint = translate(t, 'island.refreshHint', undefined, 'Revisit similar ideas in 30 seconds')
    items.push({
      id: 'refresh-due',
      status: 'waiting',
      text: refreshTitle,
      time: null,
      action: onReview ? { kind: 'goto', onClick: onReview } : undefined,
      details: {
        title: refreshTitle,
        description: [refreshHint],
      },
    })
  }

  return items
}

function createLearningIslandController(ctx, tabId, localeNs) {
  const entries = new Map()

  function getSessionsService() {
    return ctx?.get?.('sessions') ?? ctx?.sessions ?? null
  }

  function currentProjection(sessionId) {
    try {
      const binding = getSessionsService()?.binding?.(sessionId)
      return binding?.session?.projections?.faceOf?.(STATS_KEY)?.getSnapshot?.()
    } catch {
      return undefined
    }
  }

  function effectiveStats(entry) {
    if (!isTutorSessionId(ctx, entry.sessionId)) return null
    const proj = currentProjection(entry.sessionId)
    if (entry.live && entry.live.projection === proj) return entry.live.value ?? null
    return proj ?? null
  }

  function recompute(entry, { notify = true } = {}) {
    const tutor = isTutorSessionId(ctx, entry.sessionId)
    const stats = tutor ? effectiveStats(entry) : null
    const localeSnap = ctx?.locale?.getSnapshot?.()
    const localeKey = `${localeSnap?.active ?? ''}:${localeSnap?.revision ?? 0}`
    const statsSig = stats
      ? JSON.stringify({
          id: stats.current?.id ?? null,
          title: stats.current?.title ?? null,
          kpId: stats.resume?.kpId ?? null,
          headline: stats.resume?.headline ?? null,
          nextStep: stats.resume?.nextStep ?? null,
          hasDue: Boolean(stats.due > 0),
        })
      : ''

    if (statsSig !== entry.cachedStatsSig) {
      entry.cachedStatsSig = statsSig
      entry.cachedStats = stats
        ? {
            ...(stats.current ? { current: { id: stats.current.id, title: stats.current.title } } : {}),
            ...(stats.resume
              ? {
                  resume: {
                    kpId: stats.resume.kpId,
                    ...(stats.resume.headline ? { headline: stats.resume.headline } : {}),
                    ...(stats.resume.nextStep ? { nextStep: stats.resume.nextStep } : {}),
                  },
                }
              : {}),
            due: stats.due > 0 ? 1 : 0,
          }
        : null
      if (notify) {
        for (const listener of [...entry.statsListeners]) listener()
      }
    }

    const itemsSig = statsSig ? `${localeKey}|${statsSig}` : ''
    if (itemsSig !== entry.cachedItemsSig) {
      entry.cachedItemsSig = itemsSig
      const t = typeof ctx?.locale?.bind === 'function' ? ctx.locale.bind(localeNs) : null
      const next = stats
        ? buildLearningIslandItems({
            stats,
            t,
            onOpenMap: entry.onOpenMap,
            onReview: entry.onReview,
          })
        : EMPTY_ITEMS
      entry.cachedItems = next.length > 0 ? next : EMPTY_ITEMS
      if (notify) {
        for (const listener of [...entry.itemListeners]) listener()
      }
    }
  }

  async function fetchStatus(entry) {
    if (!isTutorSessionId(ctx, entry.sessionId)) return
    entry.inFlight?.abort()
    const abort = new AbortController()
    entry.inFlight = abort
    const initialProj = currentProjection(entry.sessionId)
    try {
      const value = await fetchSharedStatus(entry.sessionId, abort.signal)
      if (abort.signal.aborted || entry.inFlight !== abort) return
      if (!isTutorSessionId(ctx, entry.sessionId)) return
      if (currentProjection(entry.sessionId) !== initialProj) return
      entry.live = { projection: initialProj, value }
      recompute(entry)
    } catch {
      // Optional background island refresh must stay quiet when unavailable or aborted.
    } finally {
      if (entry.inFlight === abort) entry.inFlight = null
    }
  }

  function ensureEntry(sessionId) {
    let entry = entries.get(sessionId)
    if (!entry) {
      entry = {
        sessionId,
        itemListeners: new Set(),
        statsListeners: new Set(),
        live: null,
        wasTutor: false,
        cachedItems: EMPTY_ITEMS,
        cachedItemsSig: '',
        cachedStats: null,
        cachedStatsSig: '',
        inFlight: null,
        detach: null,
        onOpenMap: () => openLearnTab(ctx, sessionId, tabId, { view: 'map' }),
        onReview: () => {
          const t = typeof ctx?.locale?.bind === 'function' ? ctx.locale.bind(localeNs) : null
          const text = translate(
            t,
            'prompt.reviewWarmup',
            undefined,
            '[Learn] Help me revisit similar topics due today with one 30-second scenario.',
          )
          void dispatchSessionPrompt(ctx, sessionId, text).then(res => {
            if (!res?.ok) openLearnTab(ctx, sessionId, tabId, { view: 'map' })
          })
        },
      }
      entries.set(sessionId, entry)
    }
    return entry
  }

  function attach(entry) {
    if (entry.detach) return
    let boundSession = null
    let offBinding = null

    const onContextChange = () => {
      syncBindingWatchers()
      const nowTutor = isTutorSessionId(ctx, entry.sessionId)
      if (!nowTutor) {
        entry.inFlight?.abort()
        entry.inFlight = null
        entry.live = null
      } else if (!entry.wasTutor) {
        void fetchStatus(entry)
      }
      entry.wasTutor = nowTutor
      recompute(entry)
    }

    function syncBindingWatchers() {
      const nextSession = getSessionsService()?.binding?.(entry.sessionId)?.session ?? null
      if (nextSession === boundSession) return
      offBinding?.()
      boundSession = nextSession
      if (!nextSession) {
        offBinding = null
        return
      }
      const unsubs = []
      const offStats = nextSession.projections?.faceOf?.(STATS_KEY)?.subscribe?.(() => recompute(entry))
      if (typeof offStats === 'function') unsubs.push(offStats)
      const offPreset = nextSession.projections?.faceOf?.('agentPreset')?.subscribe?.(onContextChange)
      if (typeof offPreset === 'function') unsubs.push(offPreset)
      const offSnap = nextSession.subscribe?.(onContextChange)
      if (typeof offSnap === 'function') unsubs.push(offSnap)
      offBinding = () => {
        for (const unsub of unsubs) unsub()
      }
    }

    const offMap = onMapSaved(entry.sessionId, () => {
      void fetchStatus(entry)
    })
    const offLocale = ctx?.locale?.subscribe?.(() => recompute(entry))
    const offList = getSessionsService()?.list?.subscribe?.(onContextChange)
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && isTutorSessionId(ctx, entry.sessionId)) {
        void fetchStatus(entry)
      }
    }
    const hasDoc = typeof document !== 'undefined' && typeof document.addEventListener === 'function'
    if (hasDoc) document.addEventListener('visibilitychange', onVisibility)

    entry.wasTutor = isTutorSessionId(ctx, entry.sessionId)
    syncBindingWatchers()
    recompute(entry, { notify: false })
    if (entry.wasTutor) void fetchStatus(entry)

    entry.detach = () => {
      entry.inFlight?.abort()
      entry.inFlight = null
      entry.live = null
      offBinding?.()
      offBinding = null
      offMap()
      offLocale?.()
      offList?.()
      if (hasDoc) document.removeEventListener('visibilitychange', onVisibility)
    }
  }

  function releaseIfUnused(entry) {
    if (entry.itemListeners.size + entry.statsListeners.size > 0) return
    entry.detach?.()
    entry.detach = null
    if (entries.get(entry.sessionId) === entry) {
      entries.delete(entry.sessionId)
    }
  }

  return {
    observable(sessionId) {
      return {
        getSnapshot: () => {
          if (!sessionId || !isTutorSessionId(ctx, sessionId)) return EMPTY_ITEMS
          const entry = ensureEntry(sessionId)
          recompute(entry, { notify: false })
          return entry.cachedItems
        },
        subscribe: listener => {
          if (!sessionId || typeof listener !== 'function') return NOOP_SUBSCRIBE
          const entry = ensureEntry(sessionId)
          entry.itemListeners.add(listener)
          attach(entry)
          return () => {
            entry.itemListeners.delete(listener)
            releaseIfUnused(entry)
          }
        },
      }
    },
    statsFor(sessionId) {
      return {
        getSnapshot: () => {
          if (!sessionId || !isTutorSessionId(ctx, sessionId)) return null
          const entry = ensureEntry(sessionId)
          recompute(entry, { notify: false })
          return entry.cachedStats
        },
        subscribe: listener => {
          if (!sessionId || typeof listener !== 'function') return NOOP_SUBSCRIBE
          const entry = ensureEntry(sessionId)
          entry.statsListeners.add(listener)
          attach(entry)
          return () => {
            entry.statsListeners.delete(listener)
            releaseIfUnused(entry)
          }
        },
      }
    },
  }
}

export function LearningIslandIcon({ t }) {
  return <BookOpen size={15} aria-hidden="true" />
}

export function LearningIslandItemActions({ itemId, sessionId, dismissOverlay, controller, ctx, t, tabId }) {
  const statsSource = controller?.statsFor?.(sessionId)
  const isObservable = Boolean(
    statsSource && typeof statsSource.getSnapshot === 'function' && typeof statsSource.subscribe === 'function',
  )
  const subscribe = isObservable
    ? statsSource.subscribe
    : (typeof controller?.subscribe === 'function' ? listener => controller.subscribe(sessionId, listener) : NOOP_SUBSCRIBE)
  const getSnapshot = isObservable
    ? statsSource.getSnapshot
    : () => controller?.statsFor?.(sessionId) ?? null

  const stats = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  async function runPrompt(spec, fallbackTabParams) {
    if (!spec) return
    try {
      dismissOverlay?.()
    } catch {}
    const text = translate(t, spec.key, spec.args, spec.fallback)
    const res = await dispatchSessionPrompt(ctx, sessionId, text)
    if (res?.ok) return
    if (res?.reason === 'draft_busy') {
      const msg = translate(t, 'nextCard.draftBusy', undefined, 'Draft preserved. Preview:') + ' ' + text
      ctx?.get?.('contextMenus')?.notify?.(msg, false)
    }
    const opened = openLearnTab(ctx, sessionId, tabId, fallbackTabParams)
    if (!opened && res?.reason !== 'draft_busy') {
      const msg = translate(t, 'prompt.insertFailed', undefined, 'Could not insert into composer')
      ctx?.get?.('contextMenus')?.notify?.(msg, false)
    }
  }

  if (itemId === 'current-learning' && stats?.resume?.kpId) {
    const spec = resumePromptParams(stats)
    return (
      <button
        type="button"
        className="la-island-btn"
        data-action="island-resume"
        onClick={e => {
          e.stopPropagation()
          void runPrompt(spec, { view: 'map' })
        }}
      >
        {translate(t, 'island.resumeBtn', undefined, 'Continue')}
      </button>
    )
  }

  if (itemId === 'refresh-due' && stats?.due > 0) {
    return (
      <button
        type="button"
        className="la-island-btn"
        data-action="island-review"
        onClick={e => {
          e.stopPropagation()
          void runPrompt({
            key: 'prompt.reviewWarmup',
            fallback: '[Learn] Help me revisit similar topics due today with one 30-second scenario.',
          }, { view: 'map' })
        }}
      >
        <RotateCcw size={12} aria-hidden="true" />
        {translate(t, 'island.refreshBtn', undefined, 'Review')}
      </button>
    )
  }

  return null
}

// DSH shares one dock preference across chats. Use the native toggle once
// when a chat has room to dock, leaving manual changes and overlays alone.
function collapseOnSessionChange(ctx, mounted) {
  const entry = ctx.slots.entries('conversation.session.header.utilities')
    .find(item => item.options.id === 'session-panel')
  const panel = entry?.inject?.()
  if (!panel?.hooks?.dockable || !panel.hooks.visibility || !panel.toggle) return
  const { dockable, visibility } = panel.hooks
  let handledSession
  function update() {
    const id = mounted.getSnapshot()
    const room = dockable.getSnapshot().get(id)
    if (room === undefined) {
      handledSession = undefined
      return
    }
    if (id === handledSession) return
    const { pinned } = visibility.getSnapshot()
    if (pinned && !room) return
    handledSession = id
    if (pinned) panel.toggle(id)
  }
  const offSession = mounted.subscribe(update)
  const offLayout = dockable.subscribe(update)
  update()
  return () => { offSession(); offLayout() }
}

export function registerLearningIsland(ctx, slot, tabId = 'corilo-learn', localeNs = 'coriloLearn') {
  const controller = createLearningIslandController(ctx, tabId, localeNs)

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['sidebarRight', 'sessionPanelActivities'], scope => {
      if (scope.sidebarRight?.mounted) scope.effect(() => collapseOnSessionChange(ctx, scope.sidebarRight.mounted))
    })
    ctx.inject(['sessionPanelActivities'], scope => {
      if (typeof scope.sessionPanelActivities?.register !== 'function') return
      scope.effect(() => scope.sessionPanelActivities.register({
        id: ISLAND_ACTIVITY_ID,
        title: () => translate(
          typeof ctx?.locale?.bind === 'function' ? ctx.locale.bind(localeNs) : null,
          'island.title',
          undefined,
          'Tutor',
        ),
        order: 160,
        // Review and resume entries stay available in the panel without a running indicator.
        showOnIsland: false,
        uncounted: true,
        observe: sessionId => controller.observable(sessionId),
      }), 'learn-anything.session-panel-activity')
    })
  }

  if (typeof slot === 'function') {
    slot(
      'conversation.session.panel.activity.icon',
      { key: ISLAND_ACTIVITY_ID, ...(localeNs ? { locale: localeNs } : {}) },
      LearningIslandIcon,
    )
    slot(
      'conversation.session.panel.activity.item.actions',
      {
        key: ISLAND_ACTIVITY_ID,
        ...(localeNs ? { locale: localeNs } : {}),
        inject: sessionId => ({ sessionId, controller }),
      },
      props => <LearningIslandItemActions {...props} ctx={ctx} tabId={tabId} />,
    )
  }

  return controller
}
