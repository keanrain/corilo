import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as store from '../src/host/store.js'
import { ingestMaterial, validateSources } from '../src/host/ingest.js'
import { learnMap, learnNote } from '../src/host/tools.js'

async function workspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-sources-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const env = { cwd, now: () => new Date('2026-10-26T00:00:00Z') }
  await writeFile(join(cwd, 'notes.md'), '# 队列\n核心线程都忙时，队列未满就先排队。\n# 扩容\n队列已满且未达到线程数上限时才扩容。')
  const id = /id=(m-[a-z0-9]+)/.exec(await ingestMaterial.execute({ path: 'notes.md' }, env))[1]
  return {
    env, sources: [`${id}#1`, `${id}#2`, 'https://example.test/book#1'],
    bad: [`${id}#99`, 'm-unknown#1', 'javascript:alert(1)', '../outside#1', '1', ''],
  }
}

test('sources resolve against actual imported blocks and valid URLs require no fetch', async t => {
  const { env, sources, bad } = await workspace(t)
  assert.deepEqual(await validateSources(env.cwd, [` ${sources[0]} `, ...sources]), sources)
  for (const source of bad) await assert.rejects(validateSources(env.cwd, [source]))
  assert.deepEqual(await validateSources(env.cwd), [])
})

test('unresolvable sources roll back map and note edits, valid references survive reading and export', async t => {
  const { env, sources, bad } = await workspace(t)
  const save = refs => learnMap.execute({
    action: 'save', goal: '理解线程池',
    chapters: [{ title: '并发', kps: [{ id: 'pool', title: '线程池', sources: refs }] }],
  }, env)
  const invalid = { status: 400, code: 'INVALID_REQUEST' }
  for (const source of bad) await assert.rejects(save([sources[0], source]), invalid)
  assert.equal(await store.readJson(store.paths(env.cwd).kp('pool'), null), null)
  await save([sources[0], sources[2]])
  const append = source => learnNote.execute({
    action: 'save', kpId: 'pool', intuition: '先排队，再扩容',
    addEntries: [{ kind: 'pitfall', text: '核心线程忙时先看队列。', source }],
  }, env)
  const before = await store.requireKp(env.cwd, 'pool')
  for (const source of bad) await assert.rejects(append(source), invalid)
  assert.deepEqual(await store.requireKp(env.cwd, 'pool'), before)
  await append(sources[1])
  const kp = await store.requireKp(env.cwd, 'pool')
  assert.deepEqual(kp.sources, [sources[0], sources[2]])
  assert.equal(kp.notebook.entries[0].source, sources[1])
  const note = await learnNote.execute({ action: 'read', kpId: 'pool' }, env)
  for (const ref of sources) assert.ok(note.text.includes(ref))
  assert.ok(note.text.includes('《notes.md》 · 队列'))
  assert.ok(note.text.includes('《notes.md》 · 扩容'))
  const exported = await learnNote.execute({ action: 'export', kpId: 'pool' }, env)
  assert.ok(exported.text.includes('《notes.md》 · 队列'))
  assert.ok(exported.text.includes('《notes.md》 · 扩容'))
  assert.ok(!exported.text.includes(sources[1].replace('#', '\\#')))
})
