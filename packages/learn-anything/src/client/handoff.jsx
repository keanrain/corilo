import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CalendarPlus, ExternalLink, FilePlus2 } from 'lucide-react'
import { download, request } from './api.js'
import { currentMarkdown, noteName } from './batch-export.js'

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
  const code = error?.status === 404 ? 'missing'
    : error?.code === 'schedule/library-changed' || error?.status === 409 ? 'changed'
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

export async function commitHandoff(destination, body, label, t, { onSaved } = {}) {
  const value = await destination.create(body)
  const savedPath = typeof value?.path === 'string' && value.path.trim() ? value.path : null
  if (destination.kind === 'notes' ? !savedPath : !value?.id) throw new Error()
  onSaved?.(value)
  // Notification failures must not turn a confirmed write into an unknown result.
  try {
    destination.notify?.(label, {
      label: t('send.open.' + destination.kind),
      failureLabel: t('send.openFailed.' + destination.kind),
      run: () => openDestination(destination, savedPath),
    })
  } catch {}
  return { value, savedPath }
}

// Discover installed panels without probing absent endpoints. Pin a destination
// when the tutor opens, so a switched library rejects an outstanding draft.
export function hasPanel(ctx, kind) {
  return ctx.slots.entries('main').some(entry => entry.options.key === 'corilo-' + kind)
}

export function useDestination(ctx, kind, editor) {
  const panel = 'corilo-' + kind
  const installed = useSyncExternalStore(
    notify => ctx.slots.subscribe('main', notify),
    () => hasPanel(ctx, kind),
    () => false,
  )
  const [info, setInfo] = useState(null)
  useEffect(() => {
    if (!installed) { setInfo(null); return }
    const controller = new AbortController()
    post(services[kind], 'identity', {}, null, controller.signal).then(value => {
      if (controller.signal.aborted) return
      if (kind === 'notes' && value.namedCopy) setInfo({ id: value.workspaceId })
      if (kind === 'todos' && value.format === 3) setInfo({ id: value.id, supportsRequestId: Boolean(value.requestId) })
    }).catch(() => {}) // Standalone and earlier versions retain existing actions.
    return () => controller.abort()
  }, [kind, installed])
  if (!installed || !info?.id) return null
  const service = services[kind]
  return {
    id: info.id, kind, editor,
    ...(kind === 'todos' ? { supportsRequestId: info.supportsRequestId } : {}),
    open: () => ctx.get?.('layout')?.selectPanel(panel),
    notify: (text, action) => ctx.get?.('contextMenus')?.notify?.(text, true, action),
    create: body => post(service, service.create, body, info.id),
    stat: path => post(service, service.create, { method: 'stat', path }, info.id),
    browse: path => post(service, service.create, { method: 'browse', path }, info.id),
  }
}

// Pin the draft and the idempotency key to this session, destination and
// learning step. Switching panels to check an uncertain receipt must be safe.
function useSave(destination, source, t, afterSave) {
  const key = JSON.stringify([destination.kind, destination.id, source])
  const editor = destination.editor
  const [local, setLocal] = useState({})
  const current = () => editor ? editor.snapshot().handoffs.get(key) ?? {} : local
  const { draft, busy, reason, blocked } = current()
  const update = patch => {
    const next = patch && { ...current(), ...patch }
    if (editor) editor.setHandoff(key, next)
    else setLocal(next ?? {})
  }
  const [receipt, setReceipt] = useState(null)
  const trigger = useRef(null)
  const locked = useRef(false)
  function setDraft(value) {
    if (!current().busy) update({ draft: value, reason: null })
  }
  async function save(body, label, verify) {
    if (locked.current || current().busy || current().blocked) return
    locked.current = true
    update({ busy: true, reason: null })
    try {
      // Recheck the record just before creating a file. A concurrent change
      // during creation is still guarded by the versioned link write.
      if (verify) {
        const problem = await verify().catch(() => ({ reason: 'verifyFailed' }))
        if (problem) { update({ busy: false, ...problem }); return }
      }
      const { savedPath } = await commitHandoff(destination, body, label, t)
      let linked = true
      if (afterSave) {
        try { await afterSave(savedPath) }
        catch { linked = false }
      }
      update(null)
      setReceipt({ label, savedPath, linked })
    } catch (error) {
      const reason = ['occupied', 'invalid', 'changed', 'tooLarge'].includes(error?.code) ? error.code : 'unknown'
      update({ busy: false, reason, blocked: reason === 'unknown' || reason === 'changed' })
    } finally {
      locked.current = false
    }
  }
  const result = (receipt || blocked) && (
    <div className="la-handoff-result" role={receipt?.linked ? 'status' : 'alert'}>
      <span>{receipt?.label ?? t('send.' + reason)}</span>
      {receipt && !receipt.linked && <small>{t('send.linkFailed')}</small>}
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
    if (locked.current || current().busy) return
    update(null)
    setReceipt(null)
    requestAnimationFrame(() => trigger.current?.focus())
  }
  return { save, busy, result, warning, trigger, cancel, draft, setDraft, receipt }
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

// All file reads go through Notes, with the identity pinned at panel open.
// The tutor stores only a relative locator. Relinking never writes the target.
async function verifyTarget(destination, path) {
  if (!path || !/\.(md|markdown)$/i.test(path) || path.split('/').some(part => !part || part.startsWith('.'))) {
    throw Object.assign(new Error(), { code: 'missing' })
  }
  const file = await destination.stat(path)
  if (file?.kind !== 'file') throw Object.assign(new Error(), { code: 'missing' })
}

// A detached concept has no transfer form. A preview that was already open
// must still be recoverable or dismissible without writing to the library.
export function DetachedCopies({ destination, course, t }) {
  const { editor } = destination
  const items = []
  for (const [key, { draft, busy, blocked }] of editor.snapshot().handoffs) {
    if (busy || draft?.workspaceId !== destination.id ||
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

export function CopyNote({ destination, locale, sessionId, kpId, revision, link, disabled, t, refresh, previewKey }) {
  const [path, setPath] = useState(null)
  const [choices, setChoices] = useState([])
  const [checking, setChecking] = useState(false)
  const [problem, setProblem] = useState(null)
  const [loading, setLoading] = useState(false)
  const previewRequest = useRef(null)
  const inputId = React.useId()
  async function bind(target) {
    const next = target === null ? null : { workspaceId: destination.id, path: target }
    await request('note/link', sessionId, { kpId, expected: revision, previous: link ?? null, link: next })
    refresh?.()
  }
  const { save, busy, warning, result, trigger, cancel, draft, setDraft, receipt } = useSave(destination, kpId, t, bind)
  async function verifyRecord() {
    const read = (action, body) => request(action, sessionId, action === 'note/export' ? { ...body, locale } : body)
    const markdown = await currentMarkdown(read, kpId, draft.revision)
    if (!markdown) return { reason: 'stale' }
    if (markdown !== draft.markdown) return { reason: 'previewChanged', draft: { ...draft, markdown } }
  }
  const mismatch = link && link.workspaceId !== destination.id
  async function manage(target, open = false) {
    if (checking || disabled || busy || loading) return
    setChecking(true)
    setProblem(null)
    try {
      if (target !== null) await verifyTarget(destination, target)
      if (open) openDestination(destination, target)
      else {
        await bind(target)
        setPath(null)
        cancel()
      }
    } catch (error) {
      setProblem(error.code === 'REVISION_CONFLICT' ? 'send.stale'
        : error.code === 'changed' ? 'send.changed'
        : ['invalid', 'missing'].includes(error.code) ? 'send.missing' : 'error.unavailable')
    } finally { setChecking(false) }
  }
  function choose() {
    setPath(receipt?.savedPath ?? draft?.name ?? (mismatch ? '' : link?.path) ?? '')
    setProblem(null)
    // Keep manual entry available for subfolders or a large library.
    destination.browse('').then(files => setChoices(files.filter(item =>
      item.kind === 'file' && /\.(md|markdown)$/i.test(item.name)).map(item => item.name))).catch(() => {})
  }
  async function preview() {
    if (previewRequest.current) return
    const controller = new AbortController()
    previewRequest.current = controller
    setLoading(true)
    setProblem(null)
    try {
      const data = await request('note/export', sessionId, { kpId, notebookOnly: true, locale }, controller.signal)
      if (controller.signal.aborted) return
      if (data.scope !== 'notebook' || data.revision !== revision) { setProblem('send.stale'); return }
      setDraft({ name: noteName(data.title, t('send.prefix')), markdown: data.markdown, revision, kpId, workspaceId: destination.id })
    } catch {
      if (!controller.signal.aborted) setProblem('error.unavailable')
    } finally {
      if (previewRequest.current === controller) { previewRequest.current = null; setLoading(false) }
    }
  }
  useEffect(() => () => {
    previewRequest.current?.abort()
    previewRequest.current = null
  }, [])
  useEffect(() => {
    if (previewKey != null && !link && !disabled && !draft && !receipt) void preview()
  }, [previewKey])
  const name = draft?.name.trim()
  const stale = draft && draft.revision !== revision
  const locked = busy || checking || loading || disabled
  return <div className="la-note-link">
    {link && <div className="la-handoff-result">
      <span>{link.path}</span>
      {mismatch ? <small role="alert">{t('send.otherLibrary')}</small> :
        <button type="button" data-action="open-linked" disabled={locked} onClick={() => manage(link.path, true)}>
          <ExternalLink size={14} />{t('send.openLinked')}
        </button>}
    </div>}
    {(!link || !receipt) && result}
    {!result && draft && <form className="la-handoff" onKeyDown={e => dismiss(e, cancel)} onSubmit={e => {
      e.preventDefault()
      if (!locked && !stale && !link && name) save({ method: 'namedCopy', name, text: draft.markdown }, t('send.noteSaved', { name }), verifyRecord)
    }}>
      <label>{t('send.filename')}
        <input name="copy-name" autoFocus={document.activeElement === document.body ||
          document.activeElement === trigger.current || document.activeElement?.matches('[data-action="preview-record"]')}
          required value={draft.name} disabled={busy} onChange={e => setDraft({ ...draft, name: e.target.value })} />
      </label>
      <pre>{draft.markdown}</pre>
      <small>{t(stale || link ? 'send.stale' : 'send.copyHint')}</small>
      {warning}
      <Controls t={t} cancel={cancel} busy={busy} disabled={locked || stale || link || !name} action="createNote" />
    </form>}
    {path === null ? <div className="la-flex">
      {!draft && !link && !result && <button ref={trigger} type="button" data-action="to-notes" aria-busy={loading} disabled={locked} onClick={preview}>
        <FilePlus2 size={14} />{t('send.toNotes')}
      </button>}
      {(!draft || warning) && !busy && <button type="button" data-action="choose-link" disabled={locked} onClick={choose}>
        {t(link ? 'send.relink' : 'send.link')}
      </button>}
    </div> : <form className="la-handoff" onKeyDown={e => dismiss(e, () => setPath(null))} onSubmit={e => {
      e.preventDefault()
      if (path.trim()) void manage(path.trim())
    }}>
      <label>{t('send.relativePath')}
        <input name="note-path" autoFocus required list={inputId} value={path} disabled={checking} onChange={e => setPath(e.target.value)} />
        <datalist id={inputId}>{choices.map(file => <option key={file} value={file} />)}</datalist>
      </label>
      <small>{t('send.linkHint')}</small>
      <Controls t={t} cancel={() => setPath(null)} busy={checking} disabled={locked || !path.trim()} action="confirmLink" />
      {link && <button type="button" data-action="unlink" disabled={locked} onClick={() => manage(null)}>{t('send.unlink')}</button>}
    </form>}
    {problem && <small role="alert">{t(problem)}</small>}
  </div>
}

// Planner expects a local calendar date for an all-day item, even near UTC midnight.
function localDay(offset) {
  const day = new Date()
  day.setDate(day.getDate() + offset)
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, '0')).join('-')
}

export function buildPlanTaskBody(draft, requestId) {
  return {
    value: { title: draft.title.trim(), body: draft.body, startAt: draft.day || null, allDay: true },
    ...(requestId ? { requestId } : {}),
  }
}

// The next step can move to a different concept while the draft is open.
// Keep the old form reachable in the same session and destination only.
export function OtherPlanDrafts({ destination, activeId, t }) {
  const forms = []
  for (const { draft } of destination.editor?.snapshot().handoffs.values() ?? []) {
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
      buildPlanTaskBody(draft, destination.supportsRequestId ? draft.requestId : undefined),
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
