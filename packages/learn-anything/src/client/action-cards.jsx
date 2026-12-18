import React, { useRef, useState } from 'react'
import { insertIntoComposer } from './native-integrations.jsx'

export const LEARN_NEXT_ACTION = 'learn_next'

const ALLOWED_KINDS = new Set(['continue', 'example', 'explain', 'pause'])
const DEFAULT_PAUSE_WRAP = '[Learn] Please wrap up and save my resume checkpoint before pausing.'

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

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

export function parseLearnNextDetails(details) {
  if (!isPlainObject(details) || !Array.isArray(details.options)) return null
  if (details.options.length < 2 || details.options.length > 4) return null
  const seen = new Set()
  const normalized = []
  for (const raw of details.options) {
    if (!isPlainObject(raw)) return null
    if (typeof raw.id !== 'string' || typeof raw.label !== 'string' || typeof raw.prompt !== 'string') return null
    const id = raw.id.trim()
    const label = raw.label.trim()
    const prompt = raw.prompt.trim()
    if (id.length < 1 || id.length > 64 || seen.has(id)) return null
    if (label.length < 1 || label.length > 80) return null
    if (prompt.length < 1 || prompt.length > 600) return null
    let kind
    if (raw.kind !== undefined) {
      if (typeof raw.kind !== 'string' || !ALLOWED_KINDS.has(raw.kind)) return null
      kind = raw.kind
    }
    seen.add(id)
    normalized.push({ id, label, prompt, ...(kind !== undefined ? { kind } : {}) })
  }
  return normalized
}

export function isComposerBusy(ctx, sessionId) {
  if (!sessionId) return false
  const sessions = ctx?.get?.('sessions') ?? ctx?.sessions
  const actx = sessions?.scope?.(sessionId)
  const conversation = actx?.get?.('conversation')
  let inputSnap = null
  try {
    const sessionInput = conversation?.input?.for?.(actx)
    inputSnap =
      sessionInput?.state?.getSnapshot?.() ??
      sessionInput?.getSnapshot?.() ??
      sessionInput?.snapshot ??
      null
  } catch {
    inputSnap = null
  }
  // Fail closed: an unobservable composer may hold a draft we must not bypass.
  if (!inputSnap) return true
  return Boolean(
    (typeof inputSnap.draft === 'string' && inputSnap.draft.trim().length > 0) ||
    (Array.isArray(inputSnap.attachmentIds) && inputSnap.attachmentIds.length > 0) ||
    (Array.isArray(inputSnap.occurrences) && inputSnap.occurrences.length > 0) ||
    (inputSnap.phase !== undefined && inputSnap.phase !== 'plain')
  )
}

export async function dispatchSessionPrompt(ctx, sessionId, text, options = {}) {
  const prompt = typeof text === 'string' ? text.trim() : ''
  if (!sessionId || !prompt) return { ok: false, reason: 'unavailable' }

  const sessions = ctx?.get?.('sessions') ?? ctx?.sessions
  const actx = sessions?.scope?.(sessionId)
  const conversation = actx?.get?.('conversation')

  if (isComposerBusy(ctx, sessionId)) return { ok: false, reason: 'draft_busy' }

  if (typeof conversation?.send === 'function') {
    try {
      await conversation.send(prompt)
      return { ok: true, mode: 'sent' }
    } catch (error) {
      return { ok: false, reason: 'send_failed', error }
    }
  }

  if (options?.inputActions && insertIntoComposer(options.inputActions, prompt)) {
    return { ok: true, mode: 'inserted' }
  }

  return { ok: false, reason: 'unavailable' }
}

function buildOptionPrompt(opt, t) {
  if (opt.kind !== 'pause') return opt.prompt
  const rawWrap = typeof t === 'function' ? t('prompt.pauseWrap') : ''
  const wrap = typeof rawWrap === 'string' && rawWrap && rawWrap !== 'prompt.pauseWrap' ? rawWrap.trim() : ''
  if (!wrap) return `${DEFAULT_PAUSE_WRAP}\n${opt.prompt}`
  if (wrap.includes('{prompt}')) return wrap.replaceAll('{prompt}', opt.prompt)
  return `${wrap}\n${opt.prompt}`
}

export function LearnNextCardBody({ proposal, decision, sessionId, summary, fallback, act, t, ctx }) {
  const options = parseLearnNextDetails(proposal?.details)
  const [pendingId, setPendingId] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const busyRef = useRef(false)

  if (!options) return fallback

  const phase = decision?.phase || ''
  const isDismissed = phase === 'dismissed'
  const isChosen = phase === 'chosen'
  const isSettled = isDismissed || isChosen

  const notify = (text, ok = false) => {
    try {
      ctx?.get?.('contextMenus')?.notify?.(text, ok)
    } catch {}
  }

  async function choose(opt) {
    if (busyRef.current || isSettled) return
    busyRef.current = true
    setPendingId(opt.id)
    setError('')
    setNotice('')
    try {
      if (isComposerBusy(ctx, sessionId)) {
        const msg = translate(
          t,
          'nextCard.draftBusy',
          undefined,
          'Finish or clear your composer draft before sending this next step.',
        )
        setNotice(msg)
        return
      }
      const res = await act?.('choose', { optionId: opt.id })
      if (!res || res.status === 'unconfirmed') {
        const msg = translate(t, 'nextCard.failed', undefined, 'Could not confirm this step. Try again.')
        setError(msg)
        notify(msg, false)
        return
      }
      if (res.status === 'refused') {
        const msg = translate(t, 'nextCard.unavailable', undefined, 'This action is unavailable.')
        setError(msg)
        notify(msg, false)
        return
      }
      if (res.status === 'settled') {
        if (res.decision?.phase === 'dismissed') return
        const promptText = buildOptionPrompt(opt, t)
        const dispatched = await dispatchSessionPrompt(ctx, sessionId, promptText)
        if (!dispatched.ok) {
          if (dispatched.reason === 'draft_busy') {
            const msg = translate(
              t,
              'nextCard.draftBusy',
              undefined,
              'Finish or clear your composer draft before sending this next step.',
            )
            setNotice(msg)
          } else {
            const msg = translate(
              t,
              'nextCard.sendFailed',
              undefined,
              'Choice saved, but could not send the follow-up message.',
            )
            setError(msg)
            notify(msg, false)
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error && err.message
        ? err.message
        : translate(t, 'nextCard.failed', undefined, 'Could not confirm this step. Try again.')
      setError(msg)
      notify(msg, false)
    } finally {
      busyRef.current = false
      setPendingId(null)
    }
  }

  async function handleDismiss() {
    if (busyRef.current || isSettled) return
    busyRef.current = true
    setPendingId('__dismiss__')
    setError('')
    setNotice('')
    try {
      const res = await act?.('dismiss')
      if (!res || res.status === 'unconfirmed') {
        const msg = translate(t, 'nextCard.failed', undefined, 'Could not confirm this step. Try again.')
        setError(msg)
        notify(msg, false)
      } else if (res.status === 'refused') {
        const msg = translate(t, 'nextCard.unavailable', undefined, 'This action is unavailable.')
        setError(msg)
        notify(msg, false)
      }
    } catch (err) {
      const msg = err instanceof Error && err.message
        ? err.message
        : translate(t, 'nextCard.failed', undefined, 'Could not confirm this step. Try again.')
      setError(msg)
      notify(msg, false)
    } finally {
      busyRef.current = false
      setPendingId(null)
    }
  }

  const chosenOptionId = typeof decision?.data?.optionId === 'string' ? decision.data.optionId : ''
  const chosenLabel =
    (typeof decision?.data?.label === 'string' && decision.data.label.trim()) ||
    options.find(opt => opt.id === chosenOptionId)?.label ||
    chosenOptionId

  return (
    <div className="la-next-card" data-phase={phase || 'open'}>
      {summary}

      {!isSettled && (
        <>
          <div className="la-next-options" role="group" aria-label={proposal?.title || undefined}>
            {options.map(opt => (
              <button
                key={opt.id}
                type="button"
                className="la-next-btn"
                data-learn-next-option={opt.id}
                data-kind={opt.kind || 'continue'}
                disabled={Boolean(pendingId)}
                onClick={() => void choose(opt)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="la-next-footer">
            <button
              type="button"
              className="la-next-dismiss"
              data-learn-next-dismiss=""
              disabled={Boolean(pendingId)}
              onClick={() => void handleDismiss()}
            >
              {translate(t, 'nextCard.dismiss', undefined, 'Not now')}
            </button>
          </div>
        </>
      )}

      {isChosen && (
        <p className="la-next-settled" role="status" data-learn-next-settled="chosen">
          {translate(t, 'nextCard.chosen', { label: chosenLabel }, `Chosen: ${chosenLabel}`)}
        </p>
      )}

      {isDismissed && (
        <p className="la-next-settled" role="status" data-learn-next-settled="dismissed">
          {translate(t, 'nextCard.dismissed', undefined, 'Dismissed')}
        </p>
      )}

      {notice && (
        <p className="la-next-notice" role="status">
          {notice}
        </p>
      )}

      {error && (
        <p className="la-next-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export function registerLearnActionCards(ctx, localeNs = 'coriloLearn') {
  if (typeof ctx?.inject !== 'function') return
  ctx.inject(['actionCards'], scope => {
    if (typeof scope.actionCards?.register !== 'function') return
    scope.effect(() => scope.actionCards.register({
      action: LEARN_NEXT_ACTION,
      locale: localeNs,
      Body: props => <LearnNextCardBody {...props} ctx={ctx} />,
    }), 'learn-anything.action-cards-ui')
  })
}
