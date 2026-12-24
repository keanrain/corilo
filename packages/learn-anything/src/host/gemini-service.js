import { AsyncLocalStorage } from 'node:async_hooks'

// The companion owns its credentials and transport. Keep each running tool bound
// to the config and service of the Cordis instance that registered it.
const active = new AsyncLocalStorage()
const configurations = []
const services = []
const auxiliaryServices = []
const loggers = []
const statuses = new WeakMap()
let lastStatus = null

export const DEFAULT_DECISION_TIMEOUT_MS = 3000

function settings({ enabled = false, includeRepoBlocks = false, timeoutMs = DEFAULT_DECISION_TIMEOUT_MS } = {}) {
  return Object.freeze({
    enabled: enabled === true,
    includeRepoBlocks: includeRepoBlocks === true,
    timeoutMs: Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_DECISION_TIMEOUT_MS,
  })
}
const defaults = settings()

// A plugin can be reloaded or disposed out of order, even with the same service.
function register(stack, value) {
  const entry = { value }
  stack.push(entry)
  return () => {
    const index = stack.indexOf(entry)
    if (index >= 0) stack.splice(index, 1)
  }
}

export function configureDecisions(options) {
  return register(configurations, settings(options))
}
export function getDecisionConfig() {
  return active.getStore()?.config ?? configurations.at(-1)?.value ?? defaults
}
export function useGeminiDecisions(service) {
  return register(services, service)
}
export function useAuxiliaryDecisions(service) {
  return register(auxiliaryServices, service)
}
export function getGeminiDecisions() {
  const scoped = active.getStore()
  if (scoped) return scoped.service
  return services.findLast(entry => typeof entry.value?.decide === 'function')?.value
    ?? auxiliaryServices.findLast(entry => typeof entry.value?.decide === 'function')?.value
    ?? null
}
export function getDecisionBackend(service = getGeminiDecisions()) {
  if (!service || typeof service.decide !== 'function') return 'none'
  return service.backend === 'auxiliary-model' ? 'auxiliary-model' : 'gemini-decisions'
}
export function useDecisionLogger(logger) {
  if (!logger) return () => {}
  return register(loggers, logger)
}
export function getDecisionLogger() {
  const scoped = active.getStore()
  if (scoped?.logger) return scoped.logger
  return loggers.at(-1)?.value ?? null
}
export function recordDecisionStatus(status, service = getGeminiDecisions()) {
  if (!status || typeof status !== 'object') return null
  const entry = Object.freeze({
    at: typeof status.at === 'string' ? status.at : new Date().toISOString(),
    ok: status.ok === true,
    reason: typeof status.reason === 'string' ? status.reason : 'unknown',
    latencyMs: Number.isFinite(status.latencyMs) && status.latencyMs >= 0 ? Math.round(status.latencyMs) : 0,
    statusCode: Number.isInteger(status.statusCode) ? status.statusCode : null,
    timeoutMs: Number.isSafeInteger(status.timeoutMs) && status.timeoutMs > 0 ? status.timeoutMs : DEFAULT_DECISION_TIMEOUT_MS,
    cooldownUntil: Number.isFinite(status.cooldownUntil) && status.cooldownUntil > 0 ? status.cooldownUntil : null,
  })
  if (service && typeof service === 'object') statuses.set(service, entry)
  lastStatus = entry
  return entry
}
export function getDecisionStatus(service = getGeminiDecisions()) {
  if (service && typeof service === 'object') return statuses.get(service) ?? null
  return lastStatus
}
export function withDecisionConfig(options, fn) {
  return active.run({
    config: settings(options),
    service: options.service ?? null,
    logger: options.logger ?? getDecisionLogger(),
  }, fn)
}
