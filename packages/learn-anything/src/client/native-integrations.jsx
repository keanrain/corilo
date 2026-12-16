import React from 'react'
import { BookOpen, Lightbulb } from 'lucide-react'
import { useTutorSession } from './api.js'

const MAX_EXCERPT_CHARS = 400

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
  const { readText, clearSelection, dismiss, inputActions, useAccess, t, ctx } = props
  const sessionId = useTutorSession(props)
  const canSend = useAccess?.('session/prompt') !== false && Boolean(inputActions)
  if (!sessionId) return null
  function handleProbe() {
    const excerpt = formatSelectionExcerpt(readText?.())
    if (!excerpt) {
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
  const { absolutePath, inputActions, useAccess, t, ctx } = props
  const sessionId = useTutorSession(props)
  const canSend = useAccess?.('session/prompt') !== false && Boolean(inputActions)
  if (!sessionId || !absolutePath) return null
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

export function registerNativeIntegrations(ctx, slot, tabId) {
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
