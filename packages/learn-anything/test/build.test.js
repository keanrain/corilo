import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const file = 'src/client/index.js'
const bundle = readFileSync(join(root, file), 'utf8')

test('the committed React client is reproducible from the JSX sources', () => {
  const out = mkdtempSync(join(tmpdir(), 'learn-build-'))
  try {
    execFileSync(process.execPath, [join(root, 'scripts/build.mjs'), out])
    assert.ok(readFileSync(join(out, file), 'utf8') === bundle, 'Run npm run build to update the browser bundle')
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('the DSH loader supplies React and the bundle contains no host schemas or old UI parser', () => {
  assert.match(bundle, /require\("react"\)/)
  assert.doesNotMatch(bundle, /zod|openui|posthog|learn-anything:view|sidebar\.panellist|dangerouslySetInnerHTML/i)
  assert.ok(Buffer.byteLength(bundle) < 195_000)
})
