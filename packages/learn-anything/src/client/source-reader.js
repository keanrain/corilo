/** Source material preview helpers targeting DSH's file viewer resource protocol. */

function isWindowsStylePath(v) {
  return typeof v === 'string' && (/^[A-Za-z]:[/\\]/.test(v) || v.startsWith('\\\\'))
}

export function isAbsoluteWorkspacePath(p) {
  return typeof p === 'string' && (p.startsWith('/') || isWindowsStylePath(p))
}

export function resolveWorkspacePath(cwd, path) {
  if (isAbsoluteWorkspacePath(path)) return path
  if (!cwd) return path
  const sep = isWindowsStylePath(cwd) && cwd.includes('\\') ? '\\' : '/'
  const base = cwd.replace(/[/\\]+$/, '')
  const rel = path.replace(/^(?:\.?[/\\])+/, '')
  return base + sep + rel
}

function encodeSegment(segment) {
  return encodeURIComponent(segment).replace(/%3A/gi, ':')
}

function encodePath(path) {
  return path.split('/').map(encodeSegment).join('/')
}

export function sessionFileAddress(sessionId, path) {
  const normalized = path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  return 'dsh-resource://file/session/' + encodeSegment(sessionId) + '/' + encodePath(normalized)
}

export function fileAddressFor(sessionId, cwd, path) {
  return sessionFileAddress(sessionId, resolveWorkspacePath(cwd, path))
}

function getService(ctx, key) {
  try {
    return ctx?.get?.(key) ?? ctx?.[key] ?? null
  } catch {
    return null
  }
}

export function canOpenSourcePreview(ctx, tab) {
  if (typeof tab?.actions?.openResource === 'function') return true
  const sr = getService(ctx, 'sidebarRight')
  return typeof sr?.openResourceIn === 'function' || typeof sr?.openResource === 'function'
}

export function dispatchOpenResource({ ctx, tab, sessionId, address, line } = {}) {
  if (typeof address !== 'string' || !address) return false
  const params = Number.isInteger(line) && line >= 1 ? { line } : undefined
  const options = params ? { params } : {}
  if (typeof tab?.actions?.openResource === 'function') {
    tab.actions.openResource(address, options)
    return true
  }
  const sr = getService(ctx, 'sidebarRight')
  if (typeof sr?.openResourceIn === 'function' && sessionId) {
    sr.openResourceIn(sessionId, address, options)
    return true
  }
  if (typeof sr?.openResource === 'function') {
    sr.openResource(address, options)
    return true
  }
  return false
}

export async function openMaterialSource({ ctx, tab, sessionId, cwd, ref, target, request: reqFn, onError } = {}) {
  const cleanRef = typeof ref === 'string' ? ref.trim() : ''
  const cleanSessionId = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!cleanRef || !cleanSessionId) {
    return { ok: false, reason: !cleanSessionId ? 'invalid_session' : 'invalid_ref' }
  }
  if (!canOpenSourcePreview(ctx, tab)) {
    return { ok: false, reason: 'preview_unavailable' }
  }
  try {
    let path
    let line
    if (target?.ready && target?.path) {
      path = target.path
      line = target.line
    } else if (typeof reqFn === 'function') {
      const prepared = await reqFn('material/prepare-reader', sessionId, { ref: cleanRef })
      path = prepared?.path
      line = prepared?.line
    }
    if (typeof path !== 'string' || !path) {
      try { onError?.(new Error('source_unavailable')) } catch {}
      return { ok: false, reason: 'source_unavailable' }
    }
    const sessions = getService(ctx, 'sessions')
    const resolvedCwd = cwd
      ?? sessions?.list?.getSnapshot?.()?.byId?.[sessionId]?.cwd
      ?? sessions?.binding?.(sessionId)?.session?.getSnapshot?.()?.cwd
    const address = fileAddressFor(sessionId, resolvedCwd, path)
    const opened = dispatchOpenResource({ ctx, tab, sessionId, address, line })
    if (!opened) {
      try { onError?.(new Error('preview_unavailable')) } catch {}
      return { ok: false, reason: 'preview_unavailable' }
    }
    return { ok: true, address, path, ...(Number.isInteger(line) && line >= 1 ? { line } : {}) }
  } catch (error) {
    try { onError?.(error) } catch {}
    return { ok: false, reason: 'open_failed', error }
  }
}
