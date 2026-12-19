// One real Web profile per caller-owned temporary directory. Keep credentials,
// launch URLs and all learner records out of the checkout and test output.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { startMock } from './mock-llm.mjs'

const root = resolve(import.meta.dirname, '../..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

function runtimePath() {
  const candidates = [root, resolve(root, '../../plugins/notes'), resolve(root, '../../plugins/todos')]
  const path = process.env.LEARN_ANYTHING_DSH || candidates.map(base => join(base, 'node_modules/@deepseek-ai/dsh/lib/bin.js')).find(existsSync)
  assert.ok(path, 'Set LEARN_ANYTHING_DSH to @deepseek-ai/dsh@' + pkg.engines.dsh + '/lib/bin.js')
  return realpathSync(path)
}

async function optInPreset(dsh) {
  // Cordis replaces the entire preset config. Preserve its !!js expressions
  // and the rest of its plugins via DSH's own overlay parser.
  const { loadOverlayPatches } = await import(createRequire(dsh).resolve('@deepseek-ai/dsh-app-boot'))
  const patches = loadOverlayPatches('dsh', join(root, 'cordis.patch.yml'))
  const preset = patches.flatMap(p => p.insert ?? []).find(p => p.id === 'preset-learn-tutor')
  const tools = preset.config.plugins.find(p => p.name === '@corilo/learn-anything/tools')
  tools.config = { ...tools.config, useDecisions: true }
  return preset
}

function redact(log, key) {
  return log.replaceAll(key, '[key]').replace(/https?:\/\/127\.0\.0\.1:\d+\/\?\S+/g, '[local DSH URL]')
}

export async function runProfile({
  work, driver, env = {}, useDecisions = false, mock, timeout = 120_000,
  plugins = [], patches = [], onUrl, archive, reuseProfile = false,
}) {
  if (mock == null) assert.ok(env.DEEPSEEK_API_KEY, 'A live run requires explicit model credentials')
  const dsh = runtimePath()
  const cwd = join(work, 'ws')
  const requests = join(work, 'requests')
  for (const dir of [cwd, requests]) mkdirSync(dir, { recursive: true })
  const instance = env.CORILO_INSTANCE_ROOT
  const isolated = {
    PATH: process.env.PATH, LANG: process.env.LANG, npm_config_cache: process.env.npm_config_cache,
    HOME: join(work, 'user'),
    DSH_HOME: instance ? join(instance, 'runtime/harness') : join(work, 'dsh'),
    DSH_AGENTS_HOME: instance ? join(instance, 'runtime/agents') : join(work, 'agents'),
    XDG_CONFIG_HOME: join(work, 'config'), XDG_DATA_HOME: join(work, 'data'), XDG_CACHE_HOME: join(work, 'cache'),
    DSH_PERMISSION_MODE: 'workspace-write',
  }
  mkdirSync(isolated.HOME)
  // pnpm resolves production dependencies when installing a packed archive.
  // Keep the package manager's proxy and CA settings out of the agent's environment.
  const installEnv = { ...isolated }
  if (archive) {
    for (const [key, value] of Object.entries(process.env)) {
      if (/^(https?_proxy|no_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE)$/i.test(key)) installEnv[key] = value
    }
  }
  function cli(...args) {
    const result = spawnSync(process.execPath, [dsh, ...args], { cwd, env: installEnv, encoding: 'utf8', timeout: 90_000 })
    if (result.error) throw result.error
    assert.equal(result.status, 0, 'dsh ' + args.join(' ') + ' failed\n' + result.stderr)
    return result.stdout
  }
  assert.equal(cli('--version').trim(), pkg.engines.dsh, 'DSH version differs from package.json')
  const profile = ['--profile', 'check']
  if (!reuseProfile) {
    cli(...profile, '--from-default-profile', 'web', '--dump-config')
    for (const path of [archive ? realpathSync(archive) : root, ...plugins]) cli('plugin', ...profile, 'add', path)
  }
  const patch = join(work, 'patch.json')
  const layers = [
    { id: 'workspace-controller', config: { documentsDirectory: instance ? join(instance, 'workspace') : join(work, 'documents') } },
    ...(instance ? [] : [{ id: 'learn-anything-ui', config: {
      topicsRoot: join(work, 'topics'), existingTopics: [{ name: 'SQL', cwd, sessionId: 'tutor-flow' }],
    } }]),
    { insert: [{ id: 'learn-driver', name: driver }] },
    ...patches,
  ]
  if (useDecisions) layers.push(await optInPreset(dsh))
  writeFileSync(patch, JSON.stringify(layers))

  const provider = mock == null ? null : await startMock(mock, requests)
  const hostEnv = { ...isolated, ...env }
  if (mock == null) {
    for (const key of ['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE']) {
      if (process.env[key] && !hostEnv[key]) hostEnv[key] = process.env[key]
    }
  }
  if (provider) Object.assign(hostEnv, { DEEPSEEK_API_KEY: 'sk-synthetic', DEEPSEEK_BASE_URL: provider.url })
  const host = spawn(process.execPath, [dsh, ...profile, '--patch', patch, '--no-open', '--port', '0'], {
    cwd, env: hostEnv, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = '', handedOff = false, timedOut = false
  function capture(data) {
    log += data
    if (!handedOff && onUrl) {
      const url = log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?[^\s\x1b]+)[\s\x1b]/)?.[1]
      if (url) { handedOff = true; onUrl(url) }
    }
  }
  for (const stream of [host.stdout, host.stderr]) stream.setEncoding('utf8').on('data', capture)
  const stop = () => host.kill('SIGTERM')
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  const timer = setTimeout(() => { timedOut = true; host.kill('SIGKILL') }, timeout)
  try {
    const [code, signal] = await once(host, 'close')
    log = redact(log, hostEnv.DEEPSEEK_API_KEY)
    if (timedOut || code !== 0) throw new Error('DSH ' + (timedOut ? 'timeout' : 'exit ' + (signal ?? code)) + '\n' + log.slice(-6000))
    return { requests: provider?.requests ?? [], log }
  } finally {
    clearTimeout(timer)
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
    provider?.close()
  }
}
