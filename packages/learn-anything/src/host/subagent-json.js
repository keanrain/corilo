/**
 * Run one bounded DSH `spawn` subagent that must return JSON matching an
 * output schema. Mirrors the F5 pre-read lifecycle: tutor sessions only,
 * depth-limited, timeout-bounded, and always disposed. Parent aborts are
 * rethrown; every other failure becomes `{ ok: false, reason }`.
 * @module learn-anything/subagent-json
 */
import { randomUUID } from 'node:crypto'

const DEFAULT_TIMEOUT_MS = 60_000

function abortReason(signal, fallbackError) {
  if (signal?.reason instanceof Error) return signal.reason
  if (signal?.reason !== undefined) return new DOMException(String(signal.reason), 'AbortError')
  if (fallbackError?.name === 'AbortError') return fallbackError
  return new DOMException('Subagent cancelled', 'AbortError')
}

export function extractStructured(settled) {
  if (!settled || typeof settled !== 'object') return null
  if (settled.structured !== undefined && settled.structured !== null) return settled.structured
  if (settled.structuredOutput !== undefined && settled.structuredOutput !== null) return settled.structuredOutput
  let raw
  if (typeof settled.output === 'string') raw = settled.output
  else if (Array.isArray(settled.output)) {
    raw = settled.output.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n').trim()
  }
  if (!raw) return null
  const unwrapped = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  try { return JSON.parse(unwrapped) } catch {}
  const start = unwrapped.indexOf('{')
  const end = unwrapped.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try { return JSON.parse(unwrapped.slice(start, end + 1)) } catch { return null }
}

/** True when the caller may spawn a child: a top-level tutor agent with an available `spawn` provider. */
export function canSpawnJson(subagents, agent) {
  if (!subagents || typeof subagents.startActivation !== 'function' || !agent) return false
  const header = agent.session?.header
  if (header?.origin === 'subagent' || header?.delegationDepth > 0) return false
  if (typeof subagents.getProvider === 'function') {
    const provider = subagents.getProvider('spawn')
    if (!provider) return false
  }
  return true
}

export async function runSubagentJson({ subagents, agent, cwd, label, promptText, schema, signal, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (signal?.aborted) throw abortReason(signal)
  if (!canSpawnJson(subagents, agent)) return { ok: false, reason: 'subagents_unavailable' }

  const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(new DOMException('Subagent timed out', 'TimeoutError')), limit)
  const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
  const { promise: aborted, resolve: onAbort } = Promise.withResolvers()
  if (combined.aborted) onAbort()
  else combined.addEventListener('abort', onAbort, { once: true })
  const rejectOnAbort = aborted.then(() => { throw combined.reason ?? new DOMException('Aborted', 'AbortError') })
  rejectOnAbort.catch(() => {})

  let activation = null
  let finished = false
  const dispose = async target => {
    if (target && typeof target.dispose === 'function') await target.dispose().catch(() => {})
  }

  try {
    const depth = Number.isSafeInteger(agent.session?.header?.delegationDepth) ? agent.session.header.delegationDepth : 0
    const finalPrompt = schema
      ? `${promptText}\n\n请只输出一个严格符合以下 JSON Schema 的 JSON 对象，不要调用任何工具，也不要输出额外解释：\n${JSON.stringify(schema)}`
      : promptText
    const startPromise = Promise.resolve(subagents.startActivation({
      provider: 'spawn',
      label: String(label ?? 'Learn Anything').slice(0, 64),
      delivery: 'caller',
      parent: agent,
      cwd,
      childId: randomUUID(),
      maxDepth: Math.max(1, depth + 1),
      signal: combined,
      prompt: [{ type: 'text', text: finalPrompt }],
    })).then(started => {
      if (finished) { void dispose(started); return null }
      activation = started
      return started
    })
    startPromise.catch(() => {})

    const started = await Promise.race([startPromise, rejectOnAbort])
    if (!started) {
      if (signal?.aborted) throw abortReason(signal)
      return { ok: false, reason: 'timeout' }
    }
    const settled = await Promise.race([Promise.resolve(started.result), rejectOnAbort])
    if (signal?.aborted) throw abortReason(signal)
    if (timeout.signal.aborted) return { ok: false, reason: 'timeout' }
    if (settled?.stopReason === 'aborted') return { ok: false, reason: 'subagent_aborted' }
    if (settled?.stopReason && !['completed', 'end_turn', 'stop'].includes(settled.stopReason)) {
      return { ok: false, reason: 'subagent_error' }
    }
    const value = extractStructured(settled)
    return value && typeof value === 'object' ? { ok: true, value } : { ok: false, reason: 'invalid_subagent_output' }
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal, error)
    if (timeout.signal.aborted || error?.name === 'TimeoutError') return { ok: false, reason: 'timeout' }
    const unavailable = error?.code === 'NO_PROVIDER' || error?.code === 'UNSUPPORTED_CAPABILITY'
    return { ok: false, reason: unavailable ? 'subagents_unavailable' : 'subagent_error' }
  } finally {
    finished = true
    clearTimeout(timer)
    combined.removeEventListener('abort', onAbort)
    await dispose(activation)
  }
}
