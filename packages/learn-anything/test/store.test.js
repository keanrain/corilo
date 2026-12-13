import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withWorkspaceWrite, requireKp } from '../src/host/store.js'
import { learnMap, learnNote } from '../src/host/tools.js'

test('workspace writes preserve concurrent notebook updates and recover after a failed operation', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-store-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const env = { cwd, now: () => new Date('2026-10-26T00:00:00Z') }
  await learnMap.execute({ action: 'save', goal: 'test', chapters: [{ title: 'ch', kps: [{ id: 'kp', title: 'KP' }] }] }, env)
  const add = (text, workspace = cwd) => withWorkspaceWrite(workspace, () => learnNote.execute({
    action: 'save', kpId: 'kp', addEntries: [{ kind: 'work', text }],
  }, { ...env, sessionId: text }))
  await Promise.all(Array.from({ length: 5 }, (_, i) => add(`session-${i}`, i % 2 ? join(cwd, '.') : cwd)))
  const entries = (await requireKp(cwd, 'kp')).notebook.entries
  assert.deepEqual(entries.map(e => e.text), Array.from({ length: 5 }, (_, i) => `session-${i}`))
  assert.equal(new Set(entries.map(e => e.id)).size, 5)

  const failure = withWorkspaceWrite(cwd, async () => {
    await add('rolled back')
    throw new Error('failed write')
  })
  const after = add('after-failure')
  await assert.rejects(failure, /failed write/)
  await after
  const updated = await requireKp(cwd, 'kp')
  assert.equal(updated.notebook.entries.length, 6)
  assert.equal(updated.notebook.entries.at(-1).text, 'after-failure')
  assert.equal(await withWorkspaceWrite(cwd, () => 'result'), 'result')
  await assert.rejects(requireKp(cwd, '../kp'), /invalid id/)
  await assert.rejects(requireKp(cwd, 'missing'), /unknown knowledge point/)
})
