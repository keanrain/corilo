/**
 * The DSH-provided shared Gemini Decisions service (`ctx.geminiDecisions`).
 * The host owns credentials and transport; the tutor never sees or stores an API key.
 */
const services = []
export function useGeminiDecisions(service) {
  services.push(service)
  return () => {
    const i = services.lastIndexOf(service)
    if (i >= 0) services.splice(i, 1)
  }
}
export function getGeminiDecisions() {
  for (let i = services.length - 1; i >= 0; i--) {
    if (typeof services[i]?.decide === 'function') return services[i]
  }
  return null
}
