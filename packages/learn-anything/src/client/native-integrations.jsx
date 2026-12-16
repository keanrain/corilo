import React from 'react'
import { BookOpen, Lightbulb } from 'lucide-react'
import { useTutorSession } from './api.js'

const MAX_EXCERPT_CHARS = 400

export function isTutorSessionId(ctx, sessionId) {
  if (!sessionId) return false
  const sessions = ctx.get?.('sessions')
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
  if (row?.origin === 'subagent') return false
  const preset = list?.projectionsBySession?.[sessionId]?.values?.agentPreset
    ?? row?.projectionValues?.agentPreset
  return preset === 'learn-tutor'
}

export function insertIntoComposer(inputActions, text) {
  if (!inputActions || typeof text !== 'string' || !text) return false
  if (typeof inputActions.captureInsertion === 'function' && typeof inputActions.insertText === 'function') {
    return Boolean(inputActions.insertText(text, inputActions.captureInsertion()))
  }
  if (typeof inputActions.setDraft === 'function') {
    inputActions.setDraft(text)
    return true
  }
  return false
}

export function formatSelectionExcerpt(raw) {
  const clean = typeof raw === 'string' ? raw.replace(/\s+/gu, ' ').trim() : ''
  if (!clean) return ''
  const chars = [...clean]
  return chars.length > MAX_EXCERPT_CHARS ? chars.slice(0, MAX_EXCERPT_CHARS).join('').trimEnd() + '…' : clean
}

export function SelectionProbeAction(props) {
  const { readText, clearSelection, dismiss, inputActions, useAccess, t } = props
  const sessionId = useTutorSession(props)
  if (!sessionId) return null
  const canSend = useAccess?.('session/prompt') !== false && Boolean(inputActions)
  function handleProbe() {
    const excerpt = formatSelectionExcerpt(readText?.())
    if (!excerpt) {
      dismiss?.()
      return
    }
    if (!insertIntoComposer(inputActions, t('prompt.probeSelection', { excerpt }))) return
    clearSelection?.()
    dismiss?.()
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
  const { absolutePath, inputActions, useAccess, t } = props
  const sessionId = useTutorSession(props)
  if (!sessionId || !absolutePath) return null
  const canSend = useAccess?.('session/prompt') !== false && Boolean(inputActions)
  return (
    <button
      type="button"
      className="la-doc-action"
      data-action="study-document"
      disabled={!canSend}
      title={t('document.studyHint')}
      onClick={() => insertIntoComposer(inputActions, t('prompt.studyDocument', { path: absolutePath }))}
    >
      <BookOpen size={13} aria-hidden="true" />
      {t('document.study')}
    </button>
  )
}

export function registerNativeIntegrations(ctx, slot, tabId) {
  ctx.inject?.(['commandUi'], scope => {
    scope.effect(() => scope.commandUi.decorate({
      name: 'review',
      available: session => isTutorSessionId(ctx, session?.sessionId),
      ui: {
        kind: 'action',
        run(session) {
          if (!isTutorSessionId(ctx, session?.sessionId)) return
          try {
            ctx.get?.('sidebarRight')?.openTab?.(tabId, { params: { view: 'map' } })
          } catch {}
        },
      },
    }), 'learn-anything.command-review-ui')
  })
  slot('conversation.chat.selection-actions', { id: tabId, order: 10 }, SelectionProbeAction)
  slot('sidebar.right.tab.document.actions', { id: tabId, order: 20 }, DocumentStudyAction)
}
