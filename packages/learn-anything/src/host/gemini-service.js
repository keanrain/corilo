import { AsyncLocalStorage } from 'node:async_hooks'

// The companion owns its credentials and transport. Keep each running tool bound
// to the config and service of the Cordis instance that registered it.
const active = new AsyncLocalStorage()
const configurations = []
const services = []

function settings({ enabled = false, includeRepoBlocks = false, timeoutMs = 1200 } = {}) {
  return Object.freeze({
    enabled: enabled === true,
    includeRepoBlocks: includeRepoBlocks === true,
    timeoutMs: Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : 1200,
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
export function getGeminiDecisions() {
  const scoped = active.getStore()
  if (scoped) return scoped.service
  return services.findLast(entry => typeof entry.value?.decide === 'function')?.value ?? null
}
export function withDecisionConfig(options, fn) {
  return active.run({ config: settings(options), service: options.service ?? null }, fn)
}
