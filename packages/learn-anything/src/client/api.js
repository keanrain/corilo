import { useEffect, useReducer, useRef } from 'react'

export const STATS_KEY = 'learn-anything/stats'

// A manual route edit doesn't produce a DSH tool event. Let the dock refresh
// its due count immediately when a learner skips or restores a point.
const mapListeners = new Set()
export function onMapSaved(sessionId, refresh) {
  const listener = changed => { if (changed === sessionId) refresh() }
  mapListeners.add(listener)
  return () => mapListeners.delete(listener)
}

export async function request(action, sessionId, args = {}, signal) {
  const response = await fetch('/api/learn-anything/' + action, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...args, sessionId }),
  })
  const result = await response.json()
  if (!response.ok || !result?.ok) {
    const { message, code, latest } = result?.error ?? {}
    throw Object.assign(new Error(message), { code, latest })
  }
  return result.value
}

// Session identity, preset and editor all come from the same DSH slot scope.
export function useTutorSession({ useSession, useProjection }) {
  const id = useSession(s => s.subagent || s.removed ? null : s.sessionId)
  return useProjection('agentPreset') === 'learn-tutor' ? id : null
}

// insertText checks the editor revision again at click time. Never submit the
// learner's draft, a reference chip or an attachment as part of a shortcut.
export function emptyRevision(input) {
  return input.phase === 'plain' && input.draft === '' && !input.attachmentIds.length && !input.occurrences?.length
    ? input.draftRev : null
}

export function usePrompt({ useInput, inputActions, useAccess }) {
  const draftRev = useInput(emptyRevision)
  if (useAccess('session/prompt') === false || draftRev == null || !inputActions) return null
  return text => {
    if (inputActions.insertText(text, { start: 0, end: 0, draftRev })) inputActions.submit()
  }
}

export function currentTopic(course, selected) {
  const topics = course?.chapters.flatMap(chapter => chapter.kps) ?? []
  const ids = new Set(topics.map(kp => kp.id))
  const preferred = [selected, course?.resume?.kpId, course?.stats?.current?.id]
  return preferred.find(id => ids.has(id)) ?? topics.find(kp => kp.status !== 'skipped')?.id ?? topics[0]?.id
}

export function download(filename, content, type = 'text/markdown') {
  const url = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function errorLabel(error, t) {
  const label = {
    MIGRATION_REQUIRED: 'error.migrationRequired',
    REVISION_CONFLICT: 'error.conflictRetained',
    NOTE_LIMIT_EXCEEDED: 'error.noteLimitExceeded',
    MAP_LIMIT_EXCEEDED: 'error.mapLimitExceeded',
    PAYLOAD_TOO_LARGE: 'error.payload',
    FORBIDDEN_SESSION: 'error.preset',
    EMPTY_TITLE: 'error.emptyTitle',
  }[error.code]
  if (error.code === 'INVALID_REQUEST' && error.message) return error.message
  return t(label ?? 'error.unavailable')
}

// Each note has its own base revision and draft. Refreshes cannot replace
// in-progress edits, including a refresh triggered by a tutor tool result.
export function changeDocument(doc, action) {
  switch (action.type) {
    case 'read':
      if (doc.busy) return doc
      if (doc.draft && doc.base.revision !== action.base?.revision) {
        return { ...doc, error: { code: 'REVISION_CONFLICT', latest: action.base } }
      }
      return { ...doc, base: action.base, error: null }
    case 'edit':
      return { ...doc, draft: action.draft, saved: false, error: doc.error?.latest ? doc.error : null }
    case 'saving':
      return { ...doc, busy: true, saved: false, error: null }
    case 'failed':
      return { ...doc, busy: false, saved: false, draft: doc.draft ?? action.draft, error: action.error }
    case 'saved':
      return { base: action.base, saved: true }
    case 'discard':
      return { base: doc.error?.latest ?? doc.base }
  }
}

function documents(state, { id, action }) {
  const next = new Map(state)
  next.set(id, changeDocument(state.get(id) ?? {}, action))
  return next
}

export function useDocument(kind, sessionId, id, visible, projection, refresh) {
  const [pages, dispatch] = useReducer(documents, new Map())
  const reading = useRef(null)
  const doc = pages.get(id) ?? {}
  const send = action => dispatch({ id, action })
  const params = kind === 'map' ? {} : { kpId: id }

  useEffect(() => {
    if (!visible || !sessionId || !id || doc.busy) return
    const controller = new AbortController()
    reading.current = controller
    request(kind + '/read', sessionId, params, controller.signal).then(base => {
      if (!controller.signal.aborted) send({ type: 'read', base })
    }).catch(error => {
      if (!controller.signal.aborted) send({ type: 'failed', error })
    })
    return () => controller.abort()
  }, [sessionId, kind, id, visible, projection, refresh])

  async function save(patch, draft) {
    if (doc.busy || doc.error?.latest) return
    reading.current?.abort()
    send({ type: 'saving' })
    try {
      const args = { ...params, expected: doc.base.revision, ...patch }
      send({ type: 'saved', base: await request(kind + '/save', sessionId, args) })
      if (kind === 'map') for (const notify of mapListeners) notify(sessionId)
    } catch (error) {
      send({ type: 'failed', error, draft })
    }
  }

  return {
    ...doc, save, pages, view: doc.base?.view,
    edit: draft => send({ type: 'edit', draft }),
    discard: () => send({ type: 'discard' }),
    dismiss: key => dispatch({ id: key, action: { type: 'discard' } }),
  }
}

// Only the fields covered by the map revision belong in a map write.
export function mapDraft({ goal, domain, capstone, chapters, resources }) {
  return {
    goal, domain, resources,
    capstone: capstone && {
      task: capstone.task,
      criteria: capstone.criteria.map(({ id, text, status, note }) => ({ id, text, status, note })),
    },
    chapters: chapters.map(({ id, title, kps }) => ({
      id, title,
      kps: kps.map(({ id, title, status, prerequisites, servesCriteria, sources }) =>
        ({ id, title, status, prerequisites, servesCriteria, sources })),
    })),
  }
}

export function mapPatch(view, draft) {
  const before = mapDraft(view)
  return Object.fromEntries(Object.keys(before)
    .filter(key => JSON.stringify(before[key]) !== JSON.stringify(draft[key]))
    .map(key => [key, draft[key]]))
}

export function notePatch(view, draft) {
  const patch = {}
  if (view.intuition !== draft.intuition) patch.intuition = draft.intuition
  const old = new Map(view.entries.map(e => [e.id, e]))
  const upsert = []
  for (const { id, kind, text, source = '' } of draft.entries) {
    const previous = old.get(id)
    old.delete(id)
    if (previous?.kind === kind && previous.text === text && (previous.source ?? '') === source) continue
    const entry = { kind, text }
    if (id) entry.id = id
    if (source || previous?.source) entry.source = source
    upsert.push(entry)
  }
  if (upsert.length) patch.upsertEntries = upsert
  if (old.size) patch.removeEntryIds = [...old.keys()]
  return patch
}
