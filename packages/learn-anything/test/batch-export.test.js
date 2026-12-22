import { test } from 'node:test'
import assert from 'node:assert/strict'
import { currentMarkdown, previewBatch, exportBatch, noteName } from '../src/client/batch-export.js'

function fixture(...titles) {
  const kps = titles.map((title, id) => ({ id: String(id), title }))
  const course = { chapters: [{ kps }] }
  const notes = kps.map(point => ({
    revision: 'r', view: { intuition: 'my explanation', entries: [] },
    markdown: '# ' + point.title, ...point, scope: 'notebook',
  }))
  const writes = [], links = [], handoffs = new Map()
  const target = {
    id: 'library', editor: { snapshot: () => ({ handoffs }) },
    browse: async () => [{ name: 'Study · Existing.md' }],
    create: async body => { writes.push(body); return { path: body.name } },
  }
  async function read(action, args) {
    const point = notes[args.kpId]
    switch (action) {
      case 'map/read': return { view: course }
      case 'note/read': return point
      case 'note/export': assert.ok(args.notebookOnly); return point
      case 'note/link':
        assert.equal(args.previous, null)
        assert.equal(args.expected, 'r')
        assert.equal(args.link.workspaceId, 'library')
        links.push(args)
        point.link = args.link
        return point
      default: assert.fail(action)
    }
  }
  const preview = () => previewBatch(course, target, read, 'Study', new AbortController().signal)
  return { kps, notes, target, writes, links, handoffs, read, preview }
}

test('bulk preview is read-only and skips linked, empty, in-progress and colliding destinations', async () => {
  const f = fixture('First', 'FIRST', 'existing', 'Linked', 'Empty', 'Draft', 'Café', 'Cafe\u0301')
  f.notes[3].link = { workspaceId: 'other', path: 'a.md' }
  f.notes[4].view.intuition = ' '
  f.handoffs.set(JSON.stringify(['notes', 'library', '5']), { draft: {} })
  f.kps.push(f.kps[0])
  assert.deepEqual((await f.preview()).map(x => x.status),
    ['ready', 'duplicate', 'duplicate', 'linked', 'empty', 'pending', 'ready', 'duplicate'])
  assert.equal(f.writes.length + f.links.length, 0)
  assert.equal(noteName('a/b: c', 'Study'), 'Study · a b c.md')
})

test('confirmation checks current course, revision, source and link before writing, never overwrites', async () => {
  const f = fixture('keep', 'edited', 'changed source', 'linked', 'removed')
  const preview = await f.preview()
  f.notes[1].revision = 'new'
  f.notes[2].markdown += '!'
  f.notes[3].link = {}
  f.kps.pop()
  const report = await exportBatch(preview, f.target, f.read, () => {})
  assert.deepEqual(report.map(x => x.status), ['saved', 'changed', 'changed', 'changed', 'changed'])
  assert.deepEqual(f.writes, [{ method: 'namedCopy', name: 'Study · keep.md', text: '# keep' }])
  assert.equal(f.links.length, 1)
  assert.equal((await f.preview())[0].status, 'linked')
  assert.ok(report.every(row => !Object.hasOwn(row, 'markdown')))
})

test('a detached record or a change during the final render invalidates an approved preview', async () => {
  const f = fixture('Detached', 'Edited during render')
  const preview = await f.preview()
  f.notes[0].detached = true
  const read = async (action, args) => {
    const result = await f.read(action, args)
    return action === 'note/export' ? { ...result, revision: 'new' } : result
  }
  assert.equal(await currentMarkdown(read, '0', 'r'), null)
  assert.equal(await currentMarkdown(read, '1', 'r'), null)
  assert.deepEqual((await exportBatch(preview, f.target, read, () => {})).map(row => row.status), ['changed', 'changed'])
  assert.equal(f.writes.length + f.links.length, 0)
  assert.equal((await f.preview())[0].status, 'changed')
})

test('partial failures are accounted for individually and a lost reply is never retried automatically', async () => {
  const f = fixture('collision', 'lost', 'failed link', 'success')
  const preview = await f.preview()
  const attempts = []
  f.target.create = async ({ name }) => {
    attempts.push(name)
    if (name.includes('collision')) throw Object.assign(new Error(), { code: 'occupied' })
    if (name.includes('lost')) throw new Error()
    return { path: name }
  }
  const call = (action, args) => {
    if (action === 'note/link' && args.kpId === '2') throw new Error()
    return f.read(action, args)
  }
  const report = await exportBatch(preview, f.target, call, () => {})
  assert.deepEqual(report.map(x => x.status), ['duplicate', 'unknown', 'unlinked', 'saved'])
  assert.equal(attempts.length, 4)
  assert.deepEqual(f.links.map(link => link.kpId), ['3'])
})
