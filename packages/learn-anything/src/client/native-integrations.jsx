import React from 'react'
import { BookOpen, Lightbulb } from 'lucide-react'
import { conceptNames, request, useTutorSession } from './api.js'

const MAX_EXCERPT_CHARS = 4000

export function isTutorSessionId(ctx, sessionId) {
  if (!sessionId) return false
  try {
    const sessions = ctx?.get?.('sessions') ?? ctx?.sessions
    if (!sessions) return false
    const binding = sessions.binding?.(sessionId)
    if (binding?.session) {
      const snap = binding.session.getSnapshot?.()
      if (snap?.removed || snap?.subagent) return false
      const livePreset = binding.session.projections?.faceOf?.('agentPreset')?.getSnapshot?.()
      if (typeof livePreset === 'string') return livePreset === 'learn-tutor'
    }
    const list = sessions.list?.getSnapshot?.()
    const row = list?.byId?.[sessionId]
    if (row?.removed || row?.origin === 'subagent' || row?.subagent) return false
    const preset = list?.projectionsBySession?.[sessionId]?.values?.agentPreset
      ?? row?.projectionValues?.agentPreset
      ?? row?.agentPreset
    return preset === 'learn-tutor'
  } catch {
    return false
  }
}

export function insertIntoComposer(inputActions, text) {
  if (!inputActions || typeof text !== 'string' || !text) return false
  if (typeof inputActions.captureInsertion === 'function' && typeof inputActions.insertText === 'function') {
    const span = inputActions.captureInsertion()
    if (!span) return false
    // Preserve a selection in the learner's draft, including reference chips.
    return Boolean(inputActions.insertText(text, { ...span, start: span.end }))
  }
  return false
}

export function formatSelectionExcerpt(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return ''
  // DSH returns Markdown. Cutting it can leave an open code fence or math block.
  let length = 0
  for (const _ of raw) if (++length > MAX_EXCERPT_CHARS) return null
  return raw
}

export function SelectionProbeAction(props) {
  const { readText, clearSelection, dismiss, inputActions, useAccess, t, ctx } = props
  const sessionId = useTutorSession(props)
  const canSend = useAccess?.('session/prompt') !== false && Boolean(inputActions)
  if (!sessionId) return null
  function handleProbe() {
    const excerpt = formatSelectionExcerpt(readText?.())
    if (!excerpt) {
      if (excerpt === null) ctx?.get?.('contextMenus')?.notify?.(t('selection.tooLong', { limit: MAX_EXCERPT_CHARS }), false)
      dismiss?.()
      return
    }
    const inserted = insertIntoComposer(inputActions, t('prompt.probeSelection', { excerpt }))
    if (inserted) clearSelection?.()
    dismiss?.()
    ctx?.get?.('contextMenus')?.notify?.(t(inserted ? 'prompt.inserted' : 'prompt.insertFailed'), inserted)
  }
  return (
    <button
      type="button"
      className="la-selection-action"
      data-action="probe-selection"
      disabled={!canSend}
      aria-label={t('selection.probe')}
      title={t('selection.probeHint')}
      onPointerDown={e => e.preventDefault()}
      onClick={handleProbe}
    >
      <Lightbulb size={13} aria-hidden="true" />
      {t('selection.probe')}
    </button>
  )
}

export function DocumentStudyAction(props) {
  const { absolutePath, hostId, inputActions, useAccess, t, ctx } = props
  const sessionId = useTutorSession(props)
  const canSend = useAccess?.('session/prompt') !== false && Boolean(inputActions)
  // Tutor ingestion resolves paths on the local host only.
  if (!sessionId || !absolutePath || hostId !== undefined) return null
  function handleStudy() {
    const inserted = insertIntoComposer(inputActions, t('prompt.studyDocument', { path: absolutePath }))
    ctx?.get?.('contextMenus')?.notify?.(t(inserted ? 'prompt.inserted' : 'prompt.insertFailed'), inserted)
  }
  return (
    <button
      type="button"
      className="la-doc-action"
      data-action="study-document"
      disabled={!canSend}
      title={t('document.studyHint')}
      onClick={handleStudy}
    >
      <BookOpen size={13} aria-hidden="true" />
      {t('document.study')}
    </button>
  )
}

export function reviewOptions(course, t) {
  const names = conceptNames(course, t)
  return (course?.chapters ?? []).flatMap(chapter => chapter.kps
    .filter(kp => kp.status !== 'skipped')
    .map(kp => ({
      id: kp.id, label: names.get(kp.id), detail: chapter.title,
      badge: kp.freshness === 'due' ? t('map.freshDue') : undefined,
    }))).sort((a, b) => Number(!!b.badge) - Number(!!a.badge))
}

export function registerNativeIntegrations(ctx, slot, tabId) {
  // Decorate only a bare /review. Hosts without commandUi keep the text command.
  const t = ctx.locale.bind('coriloLearn')
  ctx.inject?.(['commandUi'], scope => scope.effect(() => scope.commandUi.decorate({
    name: 'review',
    available: session => isTutorSessionId(ctx, session?.sessionId),
    ui: {
      kind: 'popupSelect',
      searchLabels: () => ({
        placeholder: t('review.search'), empty: t('review.empty'), noResults: t('review.none'),
      }),
      async options({ sessionId }, signal) {
        if (!isTutorSessionId(ctx, sessionId)) return []
        const snapshot = await request('map/read', sessionId, {}, signal)
        if (signal?.aborted || !isTutorSessionId(ctx, sessionId)) return []
        return reviewOptions(snapshot?.view, t)
      },
      onSelect(option, { sessionId }) {
        if (!isTutorSessionId(ctx, sessionId)) return
        const sidebar = ctx.get?.('sidebarRight')
        if (sidebar?.mounted?.getSnapshot?.() !== sessionId) return
        sidebar.openTab?.(tabId, { params: { view: 'map', review: option.id } })
      },
    },
  })))
  ctx.effect(() => ctx.on?.('command/executed', (sessionId, name, result) => {
    if (name !== 'review' || result?.kind !== 'success' || !isTutorSessionId(ctx, sessionId)) return
    try {
      const sidebarRight = ctx.get?.('sidebarRight')
      if (sidebarRight?.mounted && sidebarRight.mounted.getSnapshot?.() !== sessionId) return
      sidebarRight?.openTab?.(tabId, { params: { view: 'map' } })
    } catch {}
  }), 'learn-anything.command-review-sync')
  slot('conversation.chat.selection-actions', { id: tabId, order: 10 }, props => <SelectionProbeAction {...props} ctx={ctx} />)
  slot('sidebar.right.tab.document.actions', { id: tabId, order: 20 }, props => <DocumentStudyAction {...props} ctx={ctx} />)
}
