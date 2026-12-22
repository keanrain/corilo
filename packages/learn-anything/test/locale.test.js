import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

function dictionary(language) {
  const { meta, ...keys } = JSON.parse(readFileSync(new URL('../locale/' + language + '.json', import.meta.url)))
  assert.deepEqual(Object.keys(meta).sort(), ['description', 'title'])
  return { 'meta.title': meta.title, 'meta.description': meta.description, ...keys }
}
const zh = dictionary('zh')
const en = dictionary('en')
const placeholders = value => (value.match(/\{\w+\}/g) ?? []).sort()

const BRAND_KEYS = new Set(['meta.title', 'tab.title', 'island.title', 'topics.navTitle', 'topics.heading'])

test('native plugin metadata and both flat UI dictionaries agree on keys and placeholders', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const key of Object.keys(zh)) {
    if (!BRAND_KEYS.has(key)) assert.match(zh[key], /\p{Script=Han}/u, key)
    assert.doesNotMatch(en[key], /\p{Script=Han}/u, key)
    assert.match(en[key], /[a-z]/i, key)
    assert.deepEqual(placeholders(zh[key]), placeholders(en[key]), key)
    for (const text of [zh[key], en[key]]) assert.doesNotMatch(text.replace(/\{\w+\}/g, ''), /[{}]/, key)
  }
})

test('all static client copy exists, including generated relation, domain and resource keys', () => {
  const keys = []
  for (const file of ['api.js', 'main.jsx', 'map.jsx', 'notes.jsx', 'chip.jsx', 'chat-rows.jsx', 'visual.jsx', 'question.jsx', 'handoff.jsx', 'native-integrations.jsx', 'action-cards.jsx', 'learning-island.jsx', 'stage-goal.jsx', 'source-reader.js', 'topics-panel.jsx']) {
    const source = readFileSync(new URL('../src/client/' + file, import.meta.url), 'utf8')
    for (const match of source.matchAll(/'((?:meta|tab|resume|map|notes|visual|practice|handoff|chip|review|tool|prompt|error|send|selection|document|nextCard|island|stage|source|terminal|topics)\.[\w.]*\w)'/g)) {
      if (match[1] !== 'tool.call.toolview') keys.push(match[1])
    }
  }
  for (const key of ['single_choice', 'multiple_choice', 'reflection', 'sent', 'closed',
    'receipt.answer', 'receipt.skip', 'receipt.explain']) keys.push('practice.' + key)
  for (const key of ['equal', 'subset', 'superset', 'overlap', 'disjoint']) keys.push('visual.' + key)
  for (const key of ['conceptual', 'procedural', 'interpretive', 'craft', 'mixed']) keys.push('map.' + key)
  for (const key of ['title', 'url', 'note']) keys.push('map.resource.' + key)
  for (const key of ['notes', 'todos']) keys.push('send.open.' + key, 'send.openFailed.' + key)
  for (const key of keys) assert.ok(en[key], key)
  // Tagged shortcuts are excluded from the tutor's learner-evidence window.
  for (const key of ['reviewSingleKp', 'reviewWarmup', 'resumeContinue', 'tryCapstone', 'pauseWrap']) {
    assert.ok(zh['prompt.' + key].startsWith('【学习】'))
    assert.ok(en['prompt.' + key].startsWith('[Learn] '))
  }
})
