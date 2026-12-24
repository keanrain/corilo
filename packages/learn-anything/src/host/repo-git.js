import { spawn } from 'node:child_process'
import { lookup as dnsLookup } from 'node:dns/promises'
import { mkdtemp, rm, readdir, lstat } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function parseIpv4Octets(ip) {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const octets = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (value < 0 || value > 255) return null
    octets.push(value)
  }
  return octets
}

function isPrivateIpv4(octets) {
  const [a, b, c] = octets
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true // Link-local / cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true // 192.0.0.0/24, TEST-NET-1
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true // Benchmark 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true // TEST-NET-3
  if (a >= 224) return true // Multicast 224/4 + Reserved/Broadcast 240/4
  return false
}

function parseIpv6Groups(ip) {
  let working = ip
  if (working.includes('.')) {
    const lastColon = working.lastIndexOf(':')
    if (lastColon === -1) return null
    const octets = parseIpv4Octets(working.slice(lastColon + 1))
    if (!octets) return null
    const hi = ((octets[0] << 8) | octets[1]).toString(16)
    const lo = ((octets[2] << 8) | octets[3]).toString(16)
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`
  }
  const halves = working.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  if (halves.length === 1 && left.length !== 8) return null
  const fill = 8 - left.length - right.length
  if (fill < 0) return null
  const groups = [...left, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...right]
  if (groups.length !== 8) return null
  const parsed = []
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    parsed.push(parseInt(g, 16))
  }
  return parsed
}

export function isPrivateOrReservedIp(rawIp) {
  if (typeof rawIp !== 'string') return true
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]
  const family = isIP(ip)
  if (family === 4) {
    const octets = parseIpv4Octets(ip)
    return !octets || isPrivateIpv4(octets)
  }
  if (family === 6) {
    const g = parseIpv6Groups(ip)
    if (!g) return true
    if (g.slice(0, 6).every((n) => n === 0)) return true // ::/96 (includes ::, ::1, and deprecated IPv4-compatible IPv6)
    const embeddedV4 = [(g[6] >> 8) & 0xff, g[6] & 0xff, (g[7] >> 8) & 0xff, g[7] & 0xff]
    // ::ffff:0:0/96 IPv4-mapped
    if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff) {
      return isPrivateIpv4(embeddedV4)
    }
    // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
    if (g[0] === 0x0064 && g[1] === 0xff9b) {
      return g[2] === 1 ? true : isPrivateIpv4(embeddedV4)
    }
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true // 100::/64 discard
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true // 2001:db8::/32 documentation
    if (g[0] >= 0xfc00 && g[0] <= 0xfdff) return true // fc00::/7 ULA
    if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true // fec0::/10 deprecated site-local
    if ((g[0] & 0xff00) === 0xff00) return true // ff00::/8 multicast
    return false
  }
  return true
}

export function gitSource(value) {
  let url
  try { url = new URL(value) } catch { throw new Error('repository URL must be an HTTPS Git URL') }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error('repository URL must use HTTPS without credentials, query, or fragment')
  }
  if (url.port && url.port !== '443') {
    throw new Error('repository URL must use standard HTTPS port 443')
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('repository URL must target a public HTTPS host (private or local addresses are not allowed)')
    }
  } else if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.localdomain')
    || !host.includes('.')
  ) {
    throw new Error('repository URL must target a public HTTPS host (private or local addresses are not allowed)')
  }
  return url.href
}

export async function assertPublicGitHost(hostname, { lookup = dnsLookup, hasProxy = false } = {}) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!host) throw new Error('repository host is empty')
  if (isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('repository URL resolved to a private or local network address')
    }
    return [host]
  }
  let records
  try {
    records = await lookup(host, { all: true, verbatim: true })
  } catch (err) {
    if (hasProxy && ['ENOTFOUND', 'EAI_AGAIN'].includes(err?.code)) return []
    throw new Error('repository host could not be resolved')
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('repository host could not be resolved')
  }
  for (const entry of records) {
    if (isPrivateOrReservedIp(entry?.address)) {
      throw new Error('repository URL resolved to a private or local network address')
    }
  }
  return records.map((r) => r.address)
}

async function directoryBytes(path) {
  let total = 0
  for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) total += await directoryBytes(child)
    else if (entry.isFile()) total += (await lstat(child).catch(() => null))?.size ?? 0
    if (total > 64 * 1024 * 1024) break
  }
  return total
}

// Git is only a downloader here: no checkout hooks, submodules, inherited Git
// configuration, credentials, protocol helpers or interactive prompts.
export async function withGitRepository(value, operation, { lookup = dnsLookup } = {}) {
  const source = gitSource(value)
  const networkEnv = Object.fromEntries(['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'GIT_SSL_CAINFO'].filter((key) => process.env[key]).map((key) => [key, process.env[key]]))
  const hasProxy = Boolean(networkEnv.HTTPS_PROXY || networkEnv.https_proxy || networkEnv.ALL_PROXY || networkEnv.all_proxy)
  await assertPublicGitHost(new URL(source).hostname, { lookup, hasProxy })
  const temporary = await mkdtemp(join(tmpdir(), 'learn-repo-'))
  const directory = join(temporary, 'repo')
  const run = (args, monitor = false) => new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always',
      '-c', 'credential.helper=', '-c', 'core.hooksPath=/dev/null', '-c', 'http.followRedirects=false', ...args], {
      env: { ...networkEnv, PATH: process.env.PATH, HOME: temporary, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let output = ''
    let failure
    child.stdout.on('data', (bytes) => { output = (output + bytes).slice(-4096) })
    const timeout = setTimeout(() => { failure = new Error('repository download exceeded 60 seconds'); child.kill('SIGKILL') }, 60000)
    let checking = false
    const interval = monitor ? setInterval(async () => {
      if (checking) return
      checking = true
      try {
        if (await directoryBytes(temporary) > 64 * 1024 * 1024) {
          failure = new Error('repository download exceeded 64 MiB'); child.kill('SIGKILL')
        }
      } finally { checking = false }
    }, 100) : null
    const cleanup = () => { clearTimeout(timeout); clearInterval(interval) }
    child.on('error', (error) => { cleanup(); reject(error) })
    child.on('close', (code) => { cleanup(); code === 0 && !failure ? resolve(output.trim()) : reject(failure ?? new Error('repository download failed; check the HTTPS URL and access')) })
  })
  try {
    await run(['clone', '--depth=1', '--single-branch', '--no-tags', '--no-recurse-submodules', '--', source, directory], true)
    if (await directoryBytes(temporary) > 64 * 1024 * 1024) throw new Error('repository download exceeded 64 MiB')
    const commit = await run(['-C', directory, 'rev-parse', 'HEAD'])
    return await operation(directory, { url: source, commit })
  } finally { await rm(temporary, { recursive: true, force: true }) }
}
