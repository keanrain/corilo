import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// Capture the adapter's public Exercise props. The Chromium suite drives the actual fields.
const { outputFiles } = await build({
  entryPoints: [new URL('../src/client/quiz.js', import.meta.url).pathname],
  platform: 'node', format: 'cjs', bundle: true, write: false, external: ['react', './exercise.js'],
})

function adapter(localStorage) {
  let props
  const module = { exports: {} }
  const require = (name) => {
    if (name === 'react') return React
    assert.equal(name, './exercise.js')
    return { Exercise: (value) => { props = value; return null } }
  }
  runInNewContext(outputFiles[0].text, { module, exports: module.exports, require, localStorage })
  return (overrides = {}) => {
    renderToStaticMarkup(React.createElement(module.exports.QuizCard, { view: { id: 'q-now' }, ...overrides }))
    return props
  }
}

test('typing updates a bounded answer cache without scanning all browser storage on every keystroke', () => {
  const entries = new Map([['other', 'untouched']])
  for (let i = 1; i <= 40; i++) entries.set(`learn-anything:quiz:q-${i}:meta`, JSON.stringify({ _at: i }))
  let scans = 0
  const mount = adapter({
    get length() { return entries.size },
    key(i) { scans++; return [...entries.keys()][i] },
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  })
  const card = mount()
  card.onChange({ reason: '第' })
  assert.ok(scans > 0)
  assert.equal(entries.size, 41)
  assert.equal(entries.get('other'), 'untouched')
  assert.equal(entries.has('learn-anything:quiz:q-1:meta'), false)
  scans = 0
  card.onConfidenceChange('unsure')
  for (const reason of ['第一', '第一行', '第一行\n第二行']) card.onChange({ reason })
  assert.equal(scans, 0)
  assert.equal(mount().answers.reason, '第一行\n第二行')
  assert.equal(mount().confidence, 'unsure')
})

test('stashed composer text stays out of answer storage and survives a failed restore', () => {
  const writes = []
  const mount = adapter({ getItem: () => null, setItem: (...args) => writes.push(args) })
  let draft = '未发送的提问'
  const composer = {
    useSession: (select) => select({ sessionId: 'one' }),
    useInput: (select) => select({ phase: 'plain', attachmentIds: [], draft }),
    inputActions: { setDraft: (text) => { draft = text } },
  }
  mount(composer).onAction({ type: 'stash-draft' })
  assert.equal(draft, '')
  const blocked = mount({ ...composer, inputActions: { setDraft() { throw new Error('offline') } } })
  blocked.onAction({ type: 'restore-draft' })
  assert.equal(mount(composer).status.hasStashedDraft, true)
  mount(composer).onAction({ type: 'restore-draft' })
  assert.equal(draft, '未发送的提问')
  assert.deepEqual(writes, [])
})
