import React, { useEffect, useRef, useState } from 'react'
import { Leaf } from 'lucide-react'
import { STATS_KEY, onMapSaved, request, usePrompt, useTutorSession } from './api.js'

// A replayed tool result can be a day old. A live read supersedes only the
// projection it started with, never a newer tool result or another session.
export function currentStats(sessionId, projection, live) {
  return live && live.sessionId === sessionId && live.projection === projection ? live.value : projection
}

const inFlight = new Map()

function abortError(signal) {
  return signal.reason !== undefined ? signal.reason
    : typeof DOMException === 'function' ? new DOMException('Aborted', 'AbortError')
      : Object.assign(new Error('Aborted'), { name: 'AbortError' })
}

export function fetchSharedStatus(sessionId, signal) {
  if (signal?.aborted) return Promise.reject(abortError(signal))
  let promise = inFlight.get(sessionId)
  if (!promise) {
    promise = request('status/read', sessionId, {}).finally(() => {
      if (inFlight.get(sessionId) === promise) inFlight.delete(sessionId)
    })
    inFlight.set(sessionId, promise)
  }
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      v => { signal.removeEventListener('abort', onAbort); resolve(v) },
      e => { signal.removeEventListener('abort', onAbort); reject(e) },
    )
  })
}

export function useLiveStats(sessionId, projection) {
  const [live, setLive] = useState(null)
  const latest = useRef(projection)
  useEffect(() => { latest.current = projection }, [projection])
  useEffect(() => {
    if (!sessionId) return
    let controller
    function refresh() {
      if (document.visibilityState === 'hidden') return
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      const initial = latest.current
      fetchSharedStatus(sessionId, signal).then(value => {
        if (!signal.aborted && latest.current === initial) setLive({ sessionId, projection: initial, value })
      }).catch(() => {}) // An optional shortcut must never block the composer.
    }
    refresh()
    const detach = onMapSaved(sessionId, refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      detach()
      controller?.abort()
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [sessionId])
  return currentStats(sessionId, projection, live)
}

export function ReviewChip(props) {
  const { t } = props
  const sessionId = useTutorSession(props)
  const prompt = usePrompt(props)
  const due = useLiveStats(sessionId, props.useProjection(STATS_KEY))?.due
  if (!sessionId || !(due > 0)) return null
  const hint = t(prompt?.append ? 'chip.append' : prompt ? 'chip.dueTooltip' : 'chip.busy')
  return (
    <button type="button" className="la-task-entry la-chip" disabled={!prompt} title={hint} aria-description={hint}
      onClick={() => prompt?.(t('prompt.reviewWarmup'))}>
      <Leaf size={14} />{t('chip.dueLabel', { due })}
    </button>
  )
}
