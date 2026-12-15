import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CalendarPlus, ExternalLink, FilePlus2 } from 'lucide-react'
import { request } from './api.js'

const services = {
  notes: { base: '/api/corilo-notes/', header: 'x-corilo-workspace-id', create: 'workspace/fs' },
  todos: { base: '/api/corilo-todos/v2/', header: 'x-corilo-todos-id', create: 'tasks/create' },
}

async function post(service, method, body, identity, signal) {
  const response = await fetch(service.base + method, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'content-type': 'application/json', ...(identity ? { [service.header]: identity } : {}) },
    body: JSON.stringify(body),
  })
  const result = await response.json()
  if (response.ok && result?.ok === true) return result.value
  const error = result?.error
  if (error?.committed) throw new Error()
  const code = error?.code === 'schedule/library-changed' || error?.status === 409 ? 'changed'
    : error?.code === 'schedule/400' || error?.status === 400 ? 'invalid'
    : error?.status === 413 ? 'tooLarge' : 'unknown'
  throw Object.assign(new Error(), { code: error?.occupied ? 'occupied' : code })
}

// Discover installed panels without probing absent endpoints. Pin a destination
// when the tutor opens, so a switched library rejects an outstanding draft.
export function useDestination(ctx, kind) {
  const panel = 'corilo-' + kind
  const installed = useSyncExternalStore(
    notify => ctx.slots.subscribe('main', notify),
    () => ctx.slots.entries('main').some(entry => entry.options.key === panel),
    () => false,
  )
  const [id, setId] = useState(null)
  useEffect(() => {
    if (!installed) { setId(null); return }
    const controller = new AbortController()
    post(services[kind], 'identity', {}, null, controller.signal).then(value => {
      if (controller.signal.aborted) return
      if (kind === 'notes' && value.namedCopy) setId(value.workspaceId)
      if (kind === 'todos' && value.format === 3) setId(value.id)
    }).catch(() => {}) // Standalone and earlier versions retain existing actions.
    return () => controller.abort()
  }, [kind, installed])
  if (!installed || !id) return null
  const service = services[kind]
  return {
    id, kind,
    open: () => ctx.get('layout')?.selectPanel(panel),
    create: body => post(service, service.create, body, id),
  }
}

function useSave(destination, t) {
  const locked = useRef(false)
  const [state, set] = useState({})
  async function save(body, label) {
    if (locked.current) return
    locked.current = true
    set({ busy: true })
    try {
      const value = await destination.create(body)
      if (!value?.id && !value?.path) throw new Error()
      set({ done: label })
    } catch (error) {
      const reason = ['occupied', 'invalid', 'changed', 'tooLarge'].includes(error.code) ? error.code : 'unknown'
      // Planner v3 has no request receipts. A lost response may follow a
      // committed write. Require inspection instead of offering a blind retry.
      locked.current = reason === 'unknown' || reason === 'changed'
      set({ reason, blocked: locked.current })
    }
  }
  const result = (state.done || state.blocked) && (
    <div className="la-handoff-result" role={state.done ? 'status' : 'alert'}>
      <span>{state.done ?? t('send.' + state.reason)}</span>
      <button type="button" onClick={destination.open}>{t('send.open.' + destination.kind)}<ExternalLink size={13} /></button>
    </div>
  )
  const message = state.reason === 'invalid' ? 'invalid.' + destination.kind : state.reason
  const warning = state.reason && <small role="alert">{t('send.' + message)}</small>
  const trigger = useRef(null)
  function cancel(setDraft) {
    if (locked.current) return
    set({})
    setDraft(null)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  return { save, busy: state.busy, result, warning, trigger, cancel }
}

function dismiss(event, cancel) {
  if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  cancel()
}

function Controls({ t, cancel, busy, disabled, action }) {
  return <div className="la-flex">
    <button type="button" onClick={cancel} disabled={busy}>{t('send.cancel')}</button>
    <button type="submit" data-action={action} className="la-primary" disabled={busy || disabled}>
      {t(busy ? 'send.saving' : 'send.' + action)}
    </button>
  </div>
}

export function CopyNote({ destination, sessionId, kpId, revision, disabled, t }) {
  const [draft, setDraft] = useState(null)
  const { save, busy, warning, result, trigger, cancel } = useSave(destination, t)
  const close = () => cancel(setDraft)
  async function preview() {
    setDraft({ loading: true })
    try {
      const data = await request('note/export', sessionId, { kpId, notebookOnly: true })
      if (data.scope !== 'notebook' || data.revision !== revision) { setDraft({ stale: true }); return }
      // Never pull the learner away from an editor they switched to while waiting.
      const focus = document.activeElement === document.body || document.activeElement === trigger.current
      const title = data.title.replace(/[\\/<>:"|?*\u0000-\u001f]/gu, ' ').replace(/\s+/gu, ' ').trim()
      setDraft({ name: t('send.prefix') + ' · ' + [...title].slice(0, 50).join('') + '.md', markdown: data.markdown, focus })
    } catch { setDraft({ error: true }) }
  }
  if (result) return result
  if (!draft?.markdown) return <>
    <button ref={trigger} type="button" data-action="to-notes" aria-busy={draft?.loading} disabled={disabled || draft?.loading} onClick={preview}>
      <FilePlus2 size={14} />{t('send.toNotes')}
    </button>
    {(draft?.error || draft?.stale) && <small role="alert">{t(draft.stale ? 'send.stale' : 'error.unavailable')}</small>}
  </>
  const name = draft.name.trim()
  return <form className="la-handoff" onKeyDown={e => dismiss(e, close)} onSubmit={e => {
    e.preventDefault()
    if (!disabled && name) save({ method: 'namedCopy', name, text: draft.markdown }, t('send.noteSaved', { name }))
  }}>
    <label>{t('send.filename')}
      <input name="copy-name" autoFocus={draft.focus} required value={draft.name} disabled={busy} onChange={e => setDraft({ ...draft, name: e.target.value })} />
    </label>
    <pre>{draft.markdown}</pre>
    <small>{t(disabled ? 'send.saveFirst' : 'send.copyHint')}</small>
    {warning}
    <Controls t={t} cancel={close} busy={busy} disabled={disabled || !name} action="createNote" />
  </form>
}

// Planner expects a local calendar date for an all-day item, even near UTC midnight.
function localDay(offset) {
  const day = new Date()
  day.setDate(day.getDate() + offset)
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, '0')).join('-')
}

export function PlanStep({ destination, goal, topic, step, t }) {
  const [draft, setDraft] = useState(null)
  const { save, busy, warning, result, trigger, cancel } = useSave(destination, t)
  const close = () => cancel(setDraft)
  if (result) return result
  function prepare() {
    const title = [...step].length <= 200 ? step : [...(topic || step)].slice(0, 200).join('')
    const source = [goal, topic].filter(Boolean).join(' · ')
    const body = [t('send.source', { source }), step !== title ? step : ''].filter(Boolean).join('\n')
    setDraft({ title, day: localDay(1), body })
  }
  if (!draft) return <button ref={trigger} type="button" data-action="to-todos" onClick={prepare}>
    <CalendarPlus size={14} />{t('send.toTodos')}
  </button>
  const title = draft.title.trim()
  return <form className="la-handoff" onKeyDown={e => dismiss(e, close)} onSubmit={e => {
    e.preventDefault()
    if (title) save({ value: { title, body: draft.body, startAt: draft.day || null, allDay: true } },
      t(draft.day ? 'send.scheduled' : 'send.collected', { title, date: draft.day }))
  }}>
    <label>{t('send.taskTitle')}
      <input name="step-title" autoFocus required maxLength={200} disabled={busy} value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} />
    </label>
    <p className="la-muted">{draft.body}</p>
    <label>{t('send.day')}
      <input name="step-day" type="date" disabled={busy} value={draft.day} onChange={e => setDraft({ ...draft, day: e.target.value })} />
    </label>
    <div className="la-flex la-day-shortcuts">
      {['today', 'tomorrow', 'inbox'].map((key, i) => {
        const day = key === 'inbox' ? '' : localDay(i)
        return <button type="button" key={key} data-day={key} aria-pressed={draft.day === day} disabled={busy}
          onClick={() => setDraft({ ...draft, day })}>{t('send.' + key)}</button>
      })}
    </div>
    <small>{t(draft.day ? 'send.taskHint' : 'send.inboxHint')}</small>
    {warning}
    <Controls t={t} cancel={close} busy={busy} disabled={!title} action="createTask" />
  </form>
}
