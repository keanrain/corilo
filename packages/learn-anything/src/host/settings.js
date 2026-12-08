/**
 * Non-sensitive tutor preferences and host credential resolution.
 * API keys use the host credential provider with environment fallbacks and are never
 * written to `.learn/` or returned to browser clients.
 */
import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { homedir } from 'node:os'
import * as store from './store.js'

export const DEFAULT_PREFERENCES = Object.freeze({
  version: 1,
  decision: Object.freeze({
    enabled: false,
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/decisions',
    model: 'gemini-decision-1',
    threshold: 0.85,
    timeoutMs: 2500,
    statementCheck: true,
    materialRerank: true,
    fastGrading: true,
  }),
  ui: Object.freeze({
    compactQuiz: false,
  }),
})

const TOP_KEYS = new Set(['version', 'decision', 'ui'])
const DECISION_KEYS = new Set(['enabled', 'endpoint', 'model', 'threshold', 'timeoutMs', 'statementCheck', 'materialRerank', 'fastGrading'])
const UI_KEYS = new Set(['compactQuiz'])
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

const fail = (message, status = 400) => Object.assign(new Error(message), { status })
const cloneDefaults = () => structuredClone(DEFAULT_PREFERENCES)

export function preferencesPath(cwd) {
  return join(store.paths(cwd).root, 'preferences.json')
}

export function resolveDecisionApiKey() {
  const dedicated = process.env.LEARN_DECISION_API_KEY?.trim()
  if (dedicated) return { apiKey: dedicated, source: 'LEARN_DECISION_API_KEY' }
  const gemini = process.env.GEMINI_API_KEY?.trim()
  if (gemini) return { apiKey: gemini, source: 'GEMINI_API_KEY' }
  return { apiKey: '', source: null }
}

let credentialProvider
export function useCredentialProvider(provider) {
  credentialProvider = provider
  return () => { if (credentialProvider === provider) credentialProvider = undefined }
}
export async function resolveStoredDecisionApiKey() {
  if (credentialProvider) {
    for (const ref of ['LEARN_DECISION_API_KEY', 'GEMINI_API_KEY']) {
      const resolved = await credentialProvider.resolve(ref)
      if (resolved?.value) return { apiKey: resolved.value, source: ref }
    }
  }
  return resolveDecisionApiKey()
}
export async function saveDecisionApiKey(apiKey) {
  if (!credentialProvider) throw fail('Host credential storage unavailable')
  if (typeof apiKey !== 'string' || apiKey.length > 4096 || !apiKey.trim()) throw fail('Invalid API Key')
  try { await credentialProvider.set('LEARN_DECISION_API_KEY', apiKey.trim()) }
  catch { throw fail('Unable to save API Key to host credential storage') }
}

export function validateDecisionEndpoint(value, { allowLocalEndpoint = false } = {}) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) throw fail('Invalid decision endpoint URL')
  let url
  try { url = new URL(value.trim()) } catch { throw fail('Invalid decision endpoint URL') }
  if (url.username || url.password || url.search || url.hash || !url.hostname) {
    throw fail('Decision endpoint URL must not contain credentials, query, or fragment')
  }
  const isLocalHttp = allowLocalEndpoint && url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !isLocalHttp) {
    throw fail('Decision endpoint URL must use HTTPS')
  }
  return url.href
}

function assertKeys(obj, allowed, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw fail(`Invalid ${label}`)
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw fail(`Unsupported ${label} key: ${key}`)
  }
}

export function validatePreferences(input, options = {}) {
  const base = cloneDefaults()
  if (input === undefined || input === null) return base
  assertKeys(input, TOP_KEYS, 'preferences')
  if (input.version !== undefined && input.version !== 1) throw fail('Unsupported preferences version')

  if (input.decision !== undefined) {
    assertKeys(input.decision, DECISION_KEYS, 'decision preferences')
    const d = input.decision
    for (const flag of ['enabled', 'statementCheck', 'materialRerank', 'fastGrading']) {
      if (d[flag] !== undefined) {
        if (typeof d[flag] !== 'boolean') throw fail(`Invalid decision.${flag}`)
        base.decision[flag] = d[flag]
      }
    }
    if (d.endpoint !== undefined) base.decision.endpoint = validateDecisionEndpoint(d.endpoint, options)
    if (d.model !== undefined) {
      if (typeof d.model !== 'string' || !/^[A-Za-z0-9._:/-]{1,100}$/.test(d.model.trim())) throw fail('Invalid decision.model')
      base.decision.model = d.model.trim()
    }
    if (d.threshold !== undefined) {
      if (typeof d.threshold !== 'number' || !Number.isFinite(d.threshold) || d.threshold < 0.65 || d.threshold > 0.98) {
        throw fail('decision.threshold must be between 0.65 and 0.98')
      }
      base.decision.threshold = Number(d.threshold.toFixed(2))
    }
    if (d.timeoutMs !== undefined) {
      if (!Number.isInteger(d.timeoutMs) || d.timeoutMs < 500 || d.timeoutMs > 8000) {
        throw fail('decision.timeoutMs must be an integer between 500 and 8000')
      }
      base.decision.timeoutMs = d.timeoutMs
    }
  }

  if (input.ui !== undefined) {
    assertKeys(input.ui, UI_KEYS, 'ui preferences')
    if (input.ui.compactQuiz !== undefined) {
      if (typeof input.ui.compactQuiz !== 'boolean') throw fail('Invalid ui.compactQuiz')
      base.ui.compactQuiz = input.ui.compactQuiz
    }
  }

  return base
}

async function checkDir(path) {
  let info
  try { info = await lstat(path) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  if (!info.isDirectory() || info.isSymbolicLink()) throw fail('Learning directories must not be linked or special files')
  return info
}

async function checkFile(path) {
  let info
  try { info = await lstat(path) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 65536) {
    throw fail('Preferences must be an ordinary unlinked file')
  }
  return info
}

export function globalPreferencesDir() {
  return process.env.LEARN_ANYTHING_HOME?.trim() || join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'corilo-learn-anything')
}
export function globalPreferencesPath() {
  return join(globalPreferencesDir(), 'preferences.json')
}

/** Parsed (still sparse) preferences file, or null when absent. Validated eagerly. */
async function readRaw(dir, file, options) {
  if (!(await checkDir(dir))) return null
  if (!(await checkFile(file))) return null
  let parsed
  try { parsed = JSON.parse(await readFile(file, 'utf8')) } catch { throw fail('Invalid preferences JSON') }
  validatePreferences(parsed, options)
  return parsed
}

const mergeRaw = (base, raw, options) => validatePreferences({
  version: 1,
  decision: { ...base.decision, ...(raw?.decision ?? {}) },
  ui: { ...base.ui, ...(raw?.ui ?? {}) },
}, options)

async function writeRaw(dir, file, value) {
  if (!(await checkDir(dir))) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await checkDir(dir)
  }
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  let handle
  try {
    handle = await open(tmp, 'wx', 0o600)
    await handle.writeFile(JSON.stringify(value, null, 2) + '\n', 'utf8')
    await handle.sync()
    await handle.close()
    handle = null
    await rename(tmp, file)
  } finally {
    if (handle) await handle.close().catch(() => {})
    await rm(tmp, { force: true }).catch(() => {})
  }
}

function checkPatch(patch) {
  assertKeys(patch, TOP_KEYS, 'preferences')
  if (patch.decision !== undefined) assertKeys(patch.decision, DECISION_KEYS, 'decision preferences')
  if (patch.ui !== undefined) assertKeys(patch.ui, UI_KEYS, 'ui preferences')
}

/** Global (installation-wide) preferences: defaults plus ~/.dsh/corilo-learn-anything/preferences.json. */
export async function readGlobalPreferences(options = {}) {
  const raw = await readRaw(globalPreferencesDir(), globalPreferencesPath(), options)
  return mergeRaw(cloneDefaults(), raw, options)
}

let globalWrite = Promise.resolve()
export function saveGlobalPreferences(patch, options = {}) {
  const write = globalWrite.then(() => writeGlobalPreferences(patch, options))
  globalWrite = write.catch(() => {})
  return write
}
async function writeGlobalPreferences(patch, options) {
  checkPatch(patch)
  const current = await readGlobalPreferences(options)
  const merged = validatePreferences({
    version: 1,
    decision: { ...current.decision, ...(patch.decision ?? {}) },
    ui: { ...current.ui, ...(patch.ui ?? {}) },
  }, options)
  await writeRaw(globalPreferencesDir(), globalPreferencesPath(), merged)
  return merged
}

/** Effective preferences for one workspace: global values overlaid with the workspace override. */
export async function readPreferences(cwd, options = {}) {
  const global = await readGlobalPreferences(options)
  const raw = await readRaw(store.paths(cwd).root, preferencesPath(cwd), options)
  return mergeRaw(global, raw, options)
}

/** Saves a per-workspace override; only values differing from the global ones are stored. */
export async function savePreferences(cwd, patch, options = {}) {
  checkPatch(patch)
  const root = store.paths(cwd).root
  const file = preferencesPath(cwd)
  const global = await readGlobalPreferences(options)
  const existing = await readRaw(root, file, options)
  const next = mergeRaw(mergeRaw(global, existing, options), patch, options)
  const override = { version: 1 }
  for (const section of ['decision', 'ui']) {
    const diff = Object.fromEntries(Object.entries(next[section]).filter(([k, v]) => v !== global[section][k]))
    if (Object.keys(diff).length) override[section] = diff
  }
  if (override.decision || override.ui) await writeRaw(root, file, override)
  else await rm(file, { force: true })
  return next
}

/** Drops the per-workspace override so the workspace follows the global preferences again. */
export async function resetPreferences(cwd, options = {}) {
  const root = store.paths(cwd).root
  if (await checkDir(root) && await checkFile(preferencesPath(cwd))) await rm(preferencesPath(cwd), { force: true })
  return readPreferences(cwd, options)
}

async function keyStatus(preferences) {
  const { apiKey, source } = await resolveStoredDecisionApiKey()
  return {
    keyConfigured: Boolean(apiKey),
    keyWritable: Boolean(credentialProvider && (await credentialProvider.describe('LEARN_DECISION_API_KEY')).writable),
    keySource: source,
    active: Boolean(preferences.decision.enabled && apiKey),
  }
}

/** cwd === null → global scope; otherwise effective view for that workspace. */
export async function readSettingsView(cwd, options = {}) {
  if (cwd === null || cwd === undefined) {
    const preferences = await readGlobalPreferences(options)
    return { scope: 'global', preferences, decisionStatus: await keyStatus(preferences) }
  }
  const preferences = await readPreferences(cwd, options)
  const override = Boolean(await readRaw(store.paths(cwd).root, preferencesPath(cwd), options))
  return { scope: 'session', preferences, override, global: await readGlobalPreferences(options), decisionStatus: await keyStatus(preferences) }
}
