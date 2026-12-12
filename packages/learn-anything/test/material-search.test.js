import { test } from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMaterialIndexer, rankBlocks, rankIndexed, searchTerms } from '../src/host/material-search.js'
import { ingestMaterial, materialSearch } from '../src/host/ingest.js'

const blocks = [{ n: 1, title: 'topic', text: 'alpha' }]
test('material statistics reuse requires the same path, revision and actual content', () => {
  const index = createMaterialIndexer()
  const first = index('/one/m-1', 1, blocks)
  assert.equal(index('/one/m-1', 1, structuredClone(blocks)), first)
  assert.notEqual(index('/two/m-1', 1, blocks), first)
  assert.notEqual(index('/one/m-1', 2, blocks), first)
  const edited = index('/one/m-1', 2, [{ ...blocks[0], text: 'omega' }])
  assert.equal(edited[0].counts.get('omega'), 1)
  assert.equal(edited[0].counts.has('alpha'), false)
  assert.deepEqual(Object.keys(edited[0]).sort(), ['counts', 'length'])
})

test('retained material statistics respect LRU, total character and entry bounds', () => {
  // Each fixture occupies 10 characters and three entries (one block, two terms).
  for (const bounds of [{ maxMaterials: 2 }, { maxChars: 20 }, { maxEntries: 6 }]) {
    const index = createMaterialIndexer(bounds)
    const a = index('a', 1, blocks)
    const b = index('b', 1, blocks)
    assert.equal(index('a', 1, blocks), a)
    index('c', 1, blocks)
    assert.equal(index('a', 1, blocks), a)
    assert.notEqual(index('b', 1, blocks), b)
  }
  for (const bounds of [{ maxChars: 9 }, { maxEntries: 2 }]) {
    const index = createMaterialIndexer(bounds)
    const first = index('a', 1, blocks)
    assert.equal(first[0].counts.get('alpha'), 1)
    assert.notEqual(index('a', 1, blocks), first)
  }
})

test('cached terms preserve ranking, scores, ordering and snippets across search scopes', () => {
  const index = createMaterialIndexer()
  const documents = (id, data) => {
    const stats = index(id, 1, data)
    return data.map((block, i) => ({ ref: id + '#' + block.n, block, ...stats[i] }))
  }
  const first = documents('m-1', blocks)
  const next = documents('m-2', Array.from({ length: 42 }, (_, i) => ({
    n: i + 1, title: i % 2 ? '标题缓存' : '标题', text: '前言。'.repeat(30) + 'alpha '.repeat(i % 3) + '统计模型',
  })))
  for (const docs of [first, [...first, ...next], next]) {
    for (const query of ['ＡＬＰＨＡ alpha 统计', '缓存', 'missing', '模型 标题']) {
      const fresh = rankBlocks(docs.map(({ ref, block }) => ({ ref, block })), query)
      assert.deepEqual(rankIndexed(docs, searchTerms(query), 20), fresh.slice(0, 20))
      assert.deepEqual(rankIndexed(docs, searchTerms(query), 30), fresh.slice(0, 30))
    }
  }
})

async function imported(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-index-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const env = { cwd, now: () => new Date() }
  await writeFile(join(cwd, 'notes.md'), '# topic\nalpha')
  const result = await ingestMaterial.execute({ path: 'notes.md' }, env)
  const id = /id=(m-[a-z0-9]+)/.exec(result)[1]
  const dir = join(cwd, '.learn', 'materials', id)
  return { dir, file: join(dir, 'blocks.json'), search: (query) => materialSearch.execute({ query }, env) }
}

test('warm search re-reads imported files, ignoring stale metadata and never persisting its index', async (t) => {
  const { dir, file, search } = await imported(t)
  const before = await readdir(dir)
  const raw = await readFile(file, 'utf8')
  assert.match(await search('alpha'), /alpha/)
  assert.deepEqual(await readdir(dir), before)
  assert.equal(await readFile(file, 'utf8'), raw)
  await writeFile(file, raw.replace('alpha', 'omega'))
  assert.match(await search('alpha'), /没有匹配/)
  assert.match(await search('omega'), /omega/)
  await writeFile(file, '{')
  await assert.rejects(search('omega'), /cannot read/)
  await unlink(file)
  assert.match(await search('omega'), /没有匹配/)
})

test('a warm lookup refuses linked material files and directories', async (t) => {
  const { dir, file, search } = await imported(t)
  assert.match(await search('alpha'), /alpha/)
  const saved = file + '.original'
  await rename(file, saved)
  for (const create of [link, symlink]) {
    await create(saved, file)
    await assert.rejects(search('alpha'), /symbolic or hard links/)
    await unlink(file)
  }
  await rename(saved, file)
  assert.match(await search('alpha'), /alpha/)
  await rename(dir, dir + '-original')
  await symlink(dir + '-original', dir)
  await assert.rejects(search('alpha'), /symbolic or hard links/)
})
