import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertPublicGitHost, gitSource, isPrivateOrReservedIp, withGitRepository } from '../src/host/repo-git.js'

test('gitSource rejects private, local, reserved, non-443, and non-HTTPS URLs while accepting public HTTPS', () => {
  const blocked = [
    'http://github.com/example/repo.git',
    'file:///tmp/repo',
    'ssh://github.com/example/repo.git',
    'git@github.com:example/repo.git',
    'https://name:secret@github.com/example/repo.git',
    'https://github.com/example/repo.git?token=secret',
    'https://github.com/example/repo.git#main',
    'https://github.com:8443/example/repo.git',
    'https://localhost/repo.git',
    'https://api.localhost/repo.git',
    'https://foo.local/repo.git',
    'https://svc.internal/repo.git',
    'https://db.localdomain/repo.git',
    'https://intranet/repo.git',
    'https://127.0.0.1/repo.git',
    'https://10.0.0.1/repo.git',
    'https://172.16.0.1/repo.git',
    'https://192.168.1.1/repo.git',
    'https://169.254.169.254/latest/meta-data',
    'https://100.64.0.1/repo.git',
    'https://0x7f000001/repo.git',
    'https://[::1]/repo.git',
    'https://[::127.0.0.1]/repo.git',
    'https://[::ffff:127.0.0.1]/repo.git',
    'https://[fc00::1]/repo.git',
    'https://[fe80::1]/repo.git',
  ]
  for (const url of blocked) {
    assert.throws(() => gitSource(url), /HTTPS|port/, `expected gitSource to reject ${url}`)
  }
  assert.equal(gitSource('https://github.com/example/repo.git'), 'https://github.com/example/repo.git')
  assert.equal(gitSource('https://github.com:443/example/repo.git'), 'https://github.com/example/repo.git')
})

test('isPrivateOrReservedIp covers IPv4, IPv4-mapped, deprecated ::/96, ULA, and link-local ranges', () => {
  for (const ip of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.31.255.255', '192.168.0.1', '198.18.0.1', '224.0.0.1', '::', '::1', '::127.0.0.1', '::10.0.0.1', '::ffff:192.168.1.1', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1', 'not-an-ip']) {
    assert.equal(isPrivateOrReservedIp(ip), true, `expected ${ip} to be blocked`)
  }
  for (const ip of ['93.184.216.34', '1.1.1.1', '2606:2800:220:1:248:1893:25c8:1946', '::ffff:93.184.216.34']) {
    assert.equal(isPrivateOrReservedIp(ip), false, `expected ${ip} to be allowed`)
  }
})

test('assertPublicGitHost rejects private or mixed DNS answers and handles proxy ENOTFOUND', async () => {
  await assert.rejects(
    () => assertPublicGitHost('evil.example', { lookup: async () => [{ address: '127.0.0.1', family: 4 }] }),
    /private or local/,
  )
  await assert.rejects(
    () => assertPublicGitHost('evil.example', { lookup: async () => [{ address: '10.1.2.3', family: 4 }] }),
    /private or local/,
  )
  await assert.rejects(
    () => assertPublicGitHost('evil.example', { lookup: async () => [{ address: '::ffff:192.168.1.1', family: 6 }] }),
    /private or local/,
  )
  await assert.rejects(
    () => assertPublicGitHost('mixed.example', { lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }] }),
    /private or local/,
  )
  await assert.rejects(
    () => assertPublicGitHost('private-with-proxy.example', {
      hasProxy: true,
      lookup: async () => [{ address: '192.168.1.5', family: 4 }],
    }),
    /private or local/,
  )
  assert.deepEqual(
    await assertPublicGitHost('public.example', { lookup: async () => [{ address: '93.184.216.34', family: 4 }] }),
    ['93.184.216.34'],
  )
  assert.deepEqual(
    await assertPublicGitHost('public-v6.example', { lookup: async () => [{ address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }] }),
    ['2606:2800:220:1:248:1893:25c8:1946'],
  )
  assert.deepEqual(
    await assertPublicGitHost('proxied.example', {
      hasProxy: true,
      lookup: async () => { throw Object.assign(new Error('dns miss'), { code: 'ENOTFOUND' }) },
    }),
    [],
  )
  await assert.rejects(
    () => withGitRepository('https://blocked-dns.example/repo.git', async () => 'never', {
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    }),
    /private or local/,
  )
})
