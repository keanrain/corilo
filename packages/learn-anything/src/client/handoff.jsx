import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CalendarPlus, ExternalLink, FilePlus2 } from 'lucide-react'
import { download, pendingHandoff, request } from './api.js'

const services = {
  notes: { base: 'api/corilo-notes/', header: 'x-corilo-workspace-id', create: 'workspace/fs' },
  todos: { base: 'api/corilo-todos/v2/', header: 'x-corilo-todos-id', create: 'tasks/create' },
}

export function resolveServiceUrl(serviceOrKind, method) {
  const service = typeof serviceOrKind === 'string' ? services[serviceOrKind] : serviceOrKind
  const path = service.base + method
  if (typeof document !== 'undefined' && document?.baseURI) {
    try {
      return new URL(path, document.baseURI).toString()
    } catch {}
  }
  return '/' + path
}

async function post(service, method, body, identity, signal) {
  const response = await fetch(resolveServiceUrl(service, method), {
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

export function createRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return 'la-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

// Preserve the same id across a lost response and pane remounts. Editing
// the payload starts a new intent because Planner fingerprints the body.
export function editPlanDraft(draft, patch) {
  if (!Object.entries(patch).some(([key, value]) => draft[key] !== value)) return draft
  return { ...draft, ...patch, requestId: createRequestId() }
}

export function openDestination(destination, savedPath) {
  if (destination.kind === 'notes' && savedPath && typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('corilo-notes:open', { detail: { path: savedPath } }))
  }
  return destination.open()
}

export async function commitHandoff(destination, body, label, t) {
  const value = await destination.create(body)
  const savedPath = typeof value?.path === 'string' && value.path.trim() ? value.path : null
  if (destination.kind === 'notes' ? !savedPath : !value?.id) throw new Error()
  // Notification failures must not turn a confirmed write into an unknown result.
  try {
    destination.notify?.(label, {
      label: t('send.open.' + destination.kind),
      failureLabel: t('send.openFailed.' + destination.kind),
      run: () => openDestination(destination, savedPath),
    })
  } catch {}
  return savedPath
}

// Discover installed panels without probing absent endpoints. Pin a destination
// when the tutor opens, so a switched library rejects an outstanding draft.
export function hasPanel(ctx, kind) {
  return ctx.slots.entries('main').some(entry => entry.options.key === 'corilo-' + kind)
}

export function destinationId(kind, identity) {
  if (kind === 'todos' && identity?.format === 3 && identity.requestId === true) return identity.id
  if (kind === 'notes' && identity?.interface === 'filesmd' && identity.namedCopy === true) return identity.workspaceId
  return null
}

export function useDestination(ctx, kind, editor) {
  const panel = 'corilo-' + kind
  const installed = useSyncExternalStore(
    notify => ctx.slots.subscribe('main', notify),
    () => hasPanel(ctx, kind),
    () => false,
  )
  const [id, setId] = useState(null)
  useEffect(() => {
    if (!installed) { setId(null); return }
    const controller = new AbortController()
    post(services[kind], 'identity', {}, null, controller.signal).then(value => {
      if (!controller.signal.aborted) setId(destinationId(kind, value))
    }).catch(() => { if (!controller.signal.aborted) setId(null) })
    return () => controller.abort()
  }, [kind, installed])
  if (!installed || typeof id !== 'string' || !id) return null
  const service = services[kind]
  return {
    id, kind, editor,
    open: () => ctx.get?.('layout')?.selectPanel(panel),
    notify: (text, action) => ctx.get?.('contextMenus')?.notify?.(text, true, action),
    create: body => post(service, service.create, body, id),
  }
}

// Pin the draft and the idempotency key to this session, destination and
// learning step. Switching panels to check an uncertain receipt must be safe.
function useSave(destination, source, t) {
  const key = JSON.stringify([destination.kind, destination.id, source])
  const { editor } = destination
  const current = () => editor.snapshot().handoffs.get(key) ?? {}
  const { draft, busy, reason, blocked } = current()
  const update = patch => editor.setHandoff(key, patch && { ...current(), ...patch })
  const [receipt, setReceipt] = useState(null)
  const trigger = useRef(null)
  function setDraft(value) {
    // A late preview or an old pane must not replace newer input.
    if (current().busy || current().draft !== draft || draft === value) return
    update({ draft: value, dirty: !!draft, reason: null })
  }
  async function save(body, label, verify) {
    if (!draft || current().draft !== draft || current().busy || current().blocked) return
    update({ busy: true, reason: null })
    try {
      if (verify) {
        const problem = await verify().catch(() => ({ reason: 'verifyFailed' }))
        if (problem) { update({ busy: false, ...problem }); return }
      }
      const savedPath = await commitHandoff(destination, body, label, t)
      update(null)
      setReceipt({ label, savedPath })
    } catch (error) {
      const reason = ['occupied', 'invalid', 'changed', 'tooLarge'].includes(error?.code) ? error.code : 'unknown'
      update({ busy: false, reason, blocked: reason === 'unknown' || reason === 'changed' })
    }
  }
  const result = (receipt || blocked) && (
    <div className="la-handoff-result" role={receipt ? 'status' : 'alert'}>
      <span>{receipt?.label ?? t('send.' + reason)}</span>
      <button type="button" data-action="open-destination" onClick={() => openDestination(destination, receipt?.savedPath)}>
        {t('send.open.' + destination.kind)}<ExternalLink size={13} />
      </button>
      {blocked && <button type="button" data-action="recover-draft" onClick={() => update({ blocked: false })}>
        {t('send.recover')}
      </button>}
    </div>
  )
  const message = reason === 'invalid' ? 'invalid.' + destination.kind : reason
  const warning = reason && <small role="alert">{t('send.' + message)}</small>
  function cancel() {
    if (current().busy || current().draft !== draft) return
    update(null)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  return { save, busy, result, warning, trigger, cancel, draft, setDraft }
}

function dismiss(event, cancel) {
  if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return
  event.preventDefault()
  event.stopPropagation()
  cancel()
}

function Controls({ t, cancel, busy, disabled, action, label = action }) {
  return <div className="la-flex">
    <button type="button" onClick={cancel} disabled={busy}>{t('send.cancel')}</button>
    <button type="submit" data-action={action} className="la-primary" disabled={busy || disabled}>
      {t(busy ? 'send.saving' : 'send.' + label)}
    </button>
  </div>
}

// A detached concept has no transfer form. A preview that was already open
// must still be recoverable or dismissible without writing to the library.
export function DetachedCopies({ destination, course, t }) {
  const { editor } = destination
  const items = []
  for (const [key, item] of editor.snapshot().handoffs) {
    const { draft, busy, blocked } = item
    if (busy || !pendingHandoff(item) || draft?.workspaceId !== destination.id ||
        course.chapters.some(ch => ch.kps.some(kp => kp.id === draft.kpId))) continue
    items.push(<div key={key} className="la-sheet" data-draft="detached-copy">
      <p>{t('notes.detached', { title: draft.name })}</p>
      {blocked && <small role="alert">{t('send.unknown')}</small>}
      <div className="la-flex">
        <button onClick={() => download(draft.kpId + '.md', draft.markdown)}>{t('error.keepCopy')}</button>
        <button onClick={() => editor.setHandoff(key, null)}>{t('notes.discard')}</button>
      </div>
    </div>)
  }
  return items
}

export function noteName(title, prefix) {
  const clean = title.replace(/[\\/<>:"|?*\u0000-\u001f]/gu, ' ').replace(/\s+/gu, ' ').trim()
  return prefix + ' · ' + [...clean].slice(0, 50).join('') + '.md'
}

// A revision alone misses source and source-label changes. A changed export
// replaces only the preview, leaving the typed filename for another confirmation.
export function checkCopy(draft, copy) {
  if (copy?.scope !== 'notebook' || !copy.revision || copy.revision !== draft.revision ||
      !copy.markdown || typeof copy.markdown !== 'string') return { reason: 'stale' }
  if (draft.markdown !== undefined && draft.markdown !== copy.markdown) {
    return { reason: 'previewChanged', draft: { ...draft, markdown: copy.markdown } }
  }
}

export function CopyNote({ destination, locale, sessionId, kpId, revision, disabled, t, previewKey }) {
  const { save, busy, warning, result, trigger, cancel, draft, setDraft } = useSave(destination, kpId, t)
  const [status, setStatus] = useState(null)
  const pending = useRef(null)
  const read = signal => request('note/export', sessionId, { kpId, notebookOnly: true, locale }, signal)
  async function preview() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setStatus('loading')
    try {
      const data = await read(controller.signal)
      if (controller.signal.aborted) return
      if (checkCopy({ revision }, data)) { setStatus('send.stale'); return }
      setDraft({ name: noteName(data.title, t('send.prefix')), markdown: data.markdown, revision, kpId, workspaceId: destination.id })
      setStatus(null)
    } catch {
      if (!controller.signal.aborted) setStatus('error.unavailable')
    } finally {
      if (pending.current === controller) pending.current = null
    }
  }
  useEffect(() => () => {
    pending.current?.abort()
    pending.current = null
  }, [])
  useEffect(() => {
    if (previewKey != null && !disabled && !draft && !result) void preview()
  }, [previewKey])

  if (result) return result
  if (!draft) return <span className="la-handoff-trigger">
    <button ref={trigger} type="button" className="la-btn-secondary" data-action="to-notes" aria-busy={status === 'loading'}
      disabled={disabled || status === 'loading'} onClick={preview}>
      <FilePlus2 size={14} aria-hidden="true" />{t('send.toNotes')}
    </button>
    {status && status !== 'loading' && <small className="la-handoff-status" role="alert">{t(status)}</small>}
  </span>

  const name = draft.name.trim()
  const stale = draft.revision !== revision
  const locked = disabled || stale || !name
  return <form className="la-handoff" onKeyDown={e => dismiss(e, cancel)} onSubmit={e => {
    e.preventDefault()
    if (!locked) save({ method: 'namedCopy', name, text: draft.markdown }, t('send.noteSaved', { name }),
      async () => checkCopy(draft, await read()))
  }}>
    <label>{t('send.filename')}
      <input name="copy-name" autoFocus={typeof document !== 'undefined' && (document.activeElement === document.body ||
        document.activeElement === trigger.current || document.activeElement?.matches('[data-action="preview-record"]'))}
        required value={draft.name} disabled={busy} onChange={e => setDraft({ ...draft, name: e.target.value })} />
    </label>
    <pre>{draft.markdown}</pre>
    <small>{t(stale ? 'send.stale' : 'send.copyHint')}</small>
    {warning}
    <Controls t={t} cancel={cancel} busy={busy} disabled={locked} action="createNote" />
  </form>
}

// Planner expects a local calendar date for an all-day item, even near UTC midnight.
function localDay(offset) {
  const day = new Date()
  day.setDate(day.getDate() + offset)
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, '0')).join('-')
}

export function buildPlanTaskBody(draft) {
  return {
    value: { title: draft.title.trim(), body: draft.body, startAt: draft.day || null, allDay: true },
    requestId: draft.requestId,
  }
}

// The next step can move to a different concept while the draft is open.
// Keep the old form reachable in the same session and destination only.
export function OtherPlanDrafts({ destination, activeId, t }) {
  const forms = []
  for (const { draft } of destination.editor.snapshot().handoffs.values()) {
    const origin = draft?.origin
    if (origin?.destinationId === destination.id && origin.kpId !== activeId) {
      forms.push(<PlanStep key={origin.kpId} destination={destination} kpId={origin.kpId} t={t} />)
    }
  }
  return forms
}

export function PlanStep({ destination, kpId, goal, topic, step, t }) {
  const { save, busy, warning, result, trigger, cancel: close, draft, setDraft } =
    useSave(destination, kpId, t)
  if (result) return result
  function prepare() {
    const title = [...step].length <= 200 ? step : [...(topic || step)].slice(0, 200).join('')
    const source = [goal, topic].filter(Boolean).join(' · ')
    const body = [t('send.source', { source }), step !== title ? step : ''].filter(Boolean).join('\n')
    setDraft({ title, day: localDay(1), body, requestId: createRequestId(),
      origin: { destinationId: destination.id, kpId, goal, topic, step } })
  }
  function editDraft(patch) {
    setDraft(editPlanDraft(draft, patch))
  }
  if (!draft) return <button ref={trigger} type="button" data-action="to-todos" onClick={prepare}>
    <CalendarPlus size={14} />{t('send.toTodos')}
  </button>
  const { origin } = draft
  const changed = origin.goal !== goal || origin.topic !== topic || origin.step !== step
  const title = draft.title.trim()
  return <form className="la-handoff" onKeyDown={e => dismiss(e, close)} onSubmit={e => {
    e.preventDefault()
    if (!title) return
    save(
      buildPlanTaskBody(draft),
      t(draft.day ? 'send.scheduled' : 'send.collected', { title, date: draft.day }),
    )
  }}>
    {changed && <small role="alert">{t('send.previousStep', { step: origin.step })}</small>}
    <label>{t('send.taskTitle')}
      <input name="step-title" autoFocus={!changed} required maxLength={200} disabled={busy} value={draft.title} onChange={e => editDraft({ title: e.target.value })} />
    </label>
    <p className="la-muted">{draft.body}</p>
    <label>{t('send.day')}
      <input name="step-day" type="date" disabled={busy} value={draft.day} onChange={e => editDraft({ day: e.target.value })} />
    </label>
    <div className="la-flex la-day-shortcuts">
      {['today', 'tomorrow', 'inbox'].map((key, i) => {
        const day = key === 'inbox' ? '' : localDay(i)
        return <button type="button" key={key} data-day={key} aria-pressed={draft.day === day} disabled={busy}
          onClick={() => editDraft({ day })}>{t('send.' + key)}</button>
      })}
    </div>
    <small>{t(draft.day ? 'send.taskHint' : 'send.inboxHint')}</small>
    {warning}
    <Controls t={t} cancel={close} busy={busy} disabled={!title} action="createTask" label={changed ? 'createPrevious' : 'createTask'} />
  </form>
}
