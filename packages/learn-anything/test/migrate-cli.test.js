// Exercise the declared executable as a subprocess, including no-write preview.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const cli = join(root, pkg.bin['corilo-learn-store'])
const run = async (...args) => (await exec(process.execPath, [cli, ...args], { timeout: 20000 })).stdout

test('declared store CLI previews without writes, imports explicitly and exports to a separate workspace', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'learn-cli-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const workspace = join(directory, 'source workspace')
  const learn = join(workspace, '.learn')
  await mkdir(learn, { recursive: true })
  const bytes = '{\n  "goal": "CLI regression", "status": "planning", "chapters": []\n}\n'
  await writeFile(join(learn, 'course.json'), bytes)
  assert.match(await run('--help'), /migrate.*export.*recover/)
  await run('migrate', '--workspace', workspace)
  assert.deepEqual(await readdir(learn), ['course.json'], 'preview must not create locks, backups or a database')
  await run('migrate', '--workspace', workspace, '--apply')
  assert.equal(await readFile(join(learn, 'course.json'), 'utf8'), bytes)
  assert.ok((await readdir(learn)).includes('learner.sqlite'))
  const destination = join(directory, 'restored workspace')
  await run('export', '--workspace', workspace, '--output', destination)
  assert.deepEqual(JSON.parse(await readFile(join(destination, '.learn', 'course.json'), 'utf8')), JSON.parse(bytes))
  await assert.rejects(run('export', '--workspace', workspace, '--output', destination))
  await assert.rejects(run('migrate', '--workspace', workspace, '--apply', '--apply'))
})

test('declared store CLI import-topic previews without writes, imports SQLite + materials, and rejects duplicates', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const directory = await mkdtemp(join(directoryRoot(), 'learn-cli-import-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = join(directory, 'old-ws')
  const learn = join(source, '.learn')
  await mkdir(join(learn, 'materials'), { recursive: true })
  await writeFile(join(learn, 'course.json'), JSON.stringify({ goal: 'Linear Algebra', status: 'planning', chapters: [] }) + '\n')
  await writeFile(join(learn, 'materials', 'notes.md'), '# Vectors\nSynthetic material.\n')
  await run('migrate', '--workspace', source, '--apply')

  const topicsRoot = join(directory, 'topics')
  assert.match(await run('--help'), /import-topic/)
  const preview = JSON.parse(await run('import-topic', '--from', source, '--name', 'Linear Algebra', '--topics-root', topicsRoot))
  assert.equal(preview.action, 'import-topic')
  assert.equal(preview.preview, true)
  assert.equal(preview.sourceBackend, 'sqlite')
  assert.equal(preview.materials.files, 1)
  await assert.rejects(readdir(topicsRoot))

  const applied = JSON.parse(await run('import-topic', '--from', source, '--name', 'Linear Algebra', '--topics-root', topicsRoot, '--apply'))
  assert.equal(applied.preview, false)
  assert.equal(applied.integrity, 'ok')
  assert.equal(await readFile(join(applied.cwd, '.learn', 'materials', 'notes.md'), 'utf8'), '# Vectors\nSynthetic material.\n')
  const backend = JSON.parse(await readFile(join(applied.cwd, '.learn', '.backend.json'), 'utf8'))
  assert.equal(backend.backend, 'sqlite')
  assert.equal(backend.instanceId, applied.instanceId)

  const db = new DatabaseSync(join(topicsRoot, 'topics.sqlite'), { readOnly: true })
  try {
    const row = db.prepare('SELECT id, name, name_key, cwd FROM topics WHERE id = ?').get(applied.topicId)
    assert.deepEqual({ ...row }, { id: applied.topicId, name: 'Linear Algebra', name_key: 'linear algebra', cwd: applied.cwd })
  } finally {
    db.close()
  }

  await assert.rejects(run('import-topic', '--from', source, '--name', 'linear algebra', '--topics-root', topicsRoot, '--apply'))
})

function directoryRoot() { return tmpdir() }
