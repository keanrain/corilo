import { useEffect, useRef } from 'react'

export const STATS_KEY = 'learn-anything/stats'

// A manual route edit doesn't produce a DSH tool event. Let the dock refresh
// its due count immediately when a learner skips or restores a point.
const mapListeners = new Set()
export function onMapSaved(sessionId, refresh) {
  const listener = changed => { if (sessionId === null || changed === sessionId) refresh(changed) }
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
  const input = useInput(state => state)
  if (useAccess('session/prompt') === false || input.phase !== 'plain' || input.draftRev == null || !inputActions) return null
  const { draftRev } = input
  const append = emptyRevision(input) == null
  const end = input.draft.length
  function prompt(text, send = true) {
    // Use a zero-width insertion at the end, never replace a text selection.
    const applied = inputActions.insertText(end ? '\n' + text : text, { start: end, end, draftRev })
    if (applied && send && !append) inputActions.submit()
  }
  prompt.append = append
  return prompt
}

// Only a remembered selection may fall back to a different record. An explicit
// request (including a historical chat card) retains its identity off the map.
export function currentTopic(course, selected, explicit = false) {
  if (explicit && selected) return selected
  const topics = course?.chapters.flatMap(chapter => chapter.kps) ?? []
  const ids = new Set(topics.map(kp => kp.id))
  const preferred = [selected, course?.resume?.kpId, course?.stats?.current?.id]
  return preferred.find(id => ids.has(id)) ?? topics.find(kp => kp.status !== 'skipped')?.id ?? topics[0]?.id
}

// Composer prompts carry plain text. Number before filtering or sorting so
// even two concepts with identical titles in the same chapter are distinct.
export function conceptNames(course, t) {
  const chapters = course?.chapters ?? []
  const repeated = new Map()
  for (const chapter of chapters) for (const { title } of chapter.kps) {
    repeated.set(title, repeated.has(title))
  }
  const names = new Map()
  chapters.forEach(({ title: name, kps }, i) => kps.forEach(({ id, title }, j) => {
    names.set(id, repeated.get(title)
      ? t('map.locatedConcept', { title, name, chapter: i + 1, position: j + 1 })
      : title)
  }))
  return names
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
    INVALID_REQUEST: 'error.invalid',
  }[error.code]
  return t(label ?? 'error.unavailable')
}

// A map refresh, including one triggered by a tool, must preserve in-progress edits.
export function changeDocument(doc, action) {
  switch (action.type) {
    case 'read':
      if (doc.busy) return doc
      if (doc.draft && doc.base.revision !== action.base?.revision) {
        // After tab closure only the draft and its original revision remain.
        // A fresh authorized read supplies display data but cannot rebase the edit.
        const base = doc.base.view ? doc.base : { ...doc.base, view: action.base?.view }
        return { ...doc, base, error: { code: 'REVISION_CONFLICT', latest: action.base } }
      }
      return { ...doc, base: action.base, error: null }
    case 'edit':
      return { ...doc, draft: action.draft, saved: false, error: doc.error?.latest !== undefined ? doc.error : null }
    case 'saving':
      return { ...doc, busy: true, saved: false, error: null }
    case 'failed':
      return { ...doc, busy: false, saved: false, draft: doc.draft ?? action.draft, error: action.error }
    case 'saved':
      return { base: action.base, saved: true }
    case 'discard':
      return { base: doc.error?.latest !== undefined ? doc.error.latest : doc.base }
  }
}

// Opening an unedited preview is safe to abandon. Preserve user input and
// transfers whose result is still pending or needs to be checked in Notes/Todos.
export function pendingHandoff(item) {
  return item.dirty || item.busy || item.blocked || item.reason === 'unknown'
}

// One registry per mounted DSH client. Panes for a Session share edits and
// pending saves. Nothing goes to browser storage or the learner workspace.
export function createDraftRegistry() {
  const sessions = new Map()
  function forSession(sessionId, cwd) {
    const key = JSON.stringify([sessionId, cwd])
    if (sessions.has(key)) return sessions.get(key)
    let state = { map: new Map(), note: new Map(), handoffs: new Map(), clueSeen: null }
    const listeners = new Set()
    function publish(patch) {
      state = { ...state, ...patch }
      for (const notify of listeners) notify()
    }
    function release() {
      // Reopening must read records and archives through the authorized API.
      // Map edits and pending transfers have their own recovery state.
      const pending = new Map()
      for (const [id, doc] of state.map) {
        if (doc.draft || doc.busy) pending.set(id, {
          base: { revision: doc.base.revision }, draft: doc.draft, busy: doc.busy,
        })
      }
      const handoffs = new Map([...state.handoffs].filter(([, item]) => pendingHandoff(item)))
      state = { ...state, map: pending, note: new Map(), handoffs }
      if (!pending.size && !state.handoffs.size && !state.clueSeen) sessions.delete(key)
    }
    const editor = {
      key,
      snapshot: () => state,
      subscribe(notify) {
        // React may subscribe again after a Strict Mode effect cleanup.
        sessions.set(key, editor)
        listeners.add(notify)
        return () => {
          listeners.delete(notify)
          if (listeners.size) return
          release()
        }
      },
      dispatch(kind, id, action) {
        const pages = new Map(state[kind])
        pages.set(id, changeDocument(pages.get(id) ?? {}, action))
        publish({ [kind]: pages })
        if (!listeners.size) release() // a save settled after the last tab closed
      },
      setHandoff(id, value) {
        const handoffs = new Map(state.handoffs)
        if (value) handoffs.set(id, value)
        else handoffs.delete(id)
        publish({ handoffs })
        if (!listeners.size) release()
      },
      setClueSeen: clueSeen => publish({ clueSeen }),
    }
    sessions.set(key, editor)
    return editor
  }

  function warn(event) {
    for (const session of sessions.values()) {
      const { map, handoffs } = session.snapshot()
      if ([...handoffs.values()].some(pendingHandoff) || [...map.values()].some(doc => doc.draft || doc.busy)) {
        event.preventDefault()
        event.returnValue = true
        return
      }
    }
  }
  function listen(target) {
    target.addEventListener('beforeunload', warn)
    return () => {
      target.removeEventListener('beforeunload', warn)
      sessions.clear()
    }
  }
  return { forSession, listen }
}

export function useDocument(editor, kind, sessionId, id, visible, projection, refresh) {
  const pages = editor.snapshot()[kind]
  const reading = useRef(null)
  const doc = pages.get(id) ?? {}
  const send = action => editor.dispatch(kind, id, action)
  const params = kind === 'map' ? {} : { kpId: id }
  const restoringSave = !!doc.busy && !doc.base?.view

  useEffect(() => {
    if (!visible || !sessionId || !id || doc.busy) return
    const controller = new AbortController()
    reading.current = controller
    // A second pane can save or discard while this read is outstanding.
    const current = () => {
      const page = editor.snapshot()[kind].get(id)
      return !controller.signal.aborted && !page?.busy && page?.base === doc.base
    }
    request(kind + '/read', sessionId, params, controller.signal).then(base => {
      if (current()) send({ type: 'read', base })
    }).catch(error => {
      if (current()) send({ type: 'failed', error })
    })
    return () => controller.abort()
  }, [sessionId, kind, id, visible, projection, refresh, restoringSave])

  if (kind === 'note') return { base: doc.base, view: doc.base?.view, error: doc.error, pages }

  async function save(patch, draft) {
    if (doc.busy || doc.error?.latest !== undefined || editor.snapshot()[kind].get(id) !== doc) return
    reading.current?.abort()
    send({ type: 'saving' })
    try {
      const args = { expected: doc.base.revision, ...patch }
      send({ type: 'saved', base: await request('map/save', sessionId, args) })
      for (const notify of mapListeners) notify(sessionId)
    } catch (error) {
      send({ type: 'failed', error, draft })
    }
  }

  return {
    ...doc, save, view: doc.base?.view,
    edit: draft => send({ type: 'edit', draft }),
    discard: () => send({ type: 'discard' }),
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
