// Exercise the committed DSH registration plus real React 19 server renders.
// Interaction, projection updates and downloads run against DSH in test/browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  changeDocument, createDraftRegistry, currentTopic, emptyRevision, errorLabel, mapDraft, mapPatch, request, usePrompt,
} from '../src/client/api.js'

const require = createRequire(import.meta.url)
const jsx = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context)
    const source = transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'jsx' }).code
    return { format: 'module', shortCircuit: true, source }
  },
})
const { MapView } = await import('../src/client/map.jsx')
const { currentStats, fetchSharedStatus } = await import('../src/client/chip.jsx')
const { NotesView } = await import('../src/client/notes.jsx')
const { VisualCard } = await import('../src/client/visual.jsx')
const {
  TOPICS_PANEL_ID, TopicsPanel, TopicsTrailingBadge, createTopicsStore, formatTopicError, registerTopicsPanel,
} = await import('../src/client/topics-panel.jsx')
const { ApprenticeCard } = await import('../src/client/apprentice.jsx')
jsx.deregister()

function plugin() {
  const bundle = readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8')
  let module, tab, dict
  const definitions = new Map()
  const slots = new Map()
  const document = { head: { append() {} }, createElement: () => ({ dataset: {} }) }
  const window = new EventTarget()
  window.__ModuleLoader__ = { load: ({ factory }) => { module = factory(require) } }
  runInNewContext(bundle, { window, document })
  module.apply({
    effect: fn => fn(),
    locale: {
      register(ns, locale) { assert.equal(ns, 'coriloLearn'); dict = locale },
      bind: () => (key, props) => translate(dict.zh, key, props),
      getSnapshot: () => ({ active: 'zh' }),
    },
    sidebarRightTabs: { register(value) { tab = value } },
    uiConversation: { events: { register(value) { definitions.set(value.kind, value) } } },
    slots: {
      inject: (_, run) => run(),
      register({ name, key, locale }, component) {
        assert.equal(locale, 'coriloLearn')
        slots.set(key || name, component)
      },
    },
  })
  return { module, tab, definition: definitions.get('corilo-learn-visual'), definitions, dict, slots }
}

const { module, tab, definition, definitions, dict, slots } = plugin()
const translate = (dict, key, args = {}) => dict[key].replace(/\{(\w+)\}/g, (_, k) => args[k])
const t = (key, args) => translate(dict.zh, key, args)
const en = (key, args) => translate(dict.en, key, args)
const render = (Component, props) => renderToStaticMarkup(createElement(Component, { t, ...props }))

const resume = {
  kpId: 'a', headline: 'Orders doubled', lastAccomplished: 'Counted guests',
  openQuestion: 'Hidden hint', nextStep: 'Try two orders', artifacts: ['playground/orders.sql'],
  updatedAt: '2026-04-12T00:00:00Z',
}
const kp = {
  id: 'a', title: 'Orders', status: 'fluent', statusSource: 'learner', verified: false,
  freshness: 'due', prerequisites: [], servesCriteria: ['c1'], sources: ['m-ab12#3'],
}
const map = {
  goal: 'Understand SQL', domain: 'procedural', resume, learner: { background: 'PRIVATE' },
  capstone: { task: 'Investigate payments', criteria: [{ id: 'c1', text: 'Count guests', status: 'open', note: '' }] },
  chapters: [{ id: 'ch', title: 'Counts', kps: [kp] }], resources: [], stats: { current: { id: 'a' } },
}

test('DSH receives one retained guide tab, chat event definitions and compact tool rows', () => {
  assert.equal(module.name, '@corilo/learn-anything')
  assert.equal(tab.id, 'corilo-learn')
  assert.equal(tab.kind, tab.id)
  assert.equal(tab.keepMounted, true)
  assert.equal(tab.guide[0].title(), 'Tutor')
  assert.equal(definition.kind, 'corilo-learn-visual')
  assert.equal(definition.target, 'chat')
  assert.equal(definitions.get('corilo-learn-sources')?.target, 'chat')
  const record = definitions.get('corilo-learn-record')
  const saved = { type: 'tool/result', surfaceOp: 'append', seq: 9, data: { meta: { learnRecord: { kpId: 'a' } } } }
  assert.equal(record.match(saved).id, '9')
  assert.equal(record.match({ ...saved, data: { ...saved.data, message: { isError: true } } }), null)
  assert.deepEqual({ ...record.start({}, { event: saved }) }, { anchorSeq: 9, kpId: 'a' })
  const event = { type: 'tool/result', surfaceOp: 'append', seq: 8, data: { meta: { learnVisual: { kind: 'simulate' } } } }
  assert.equal(definition.match(event).id, '8')
  assert.equal(definition.match({ ...event, surfaceOp: 'replace' }), null)
  assert.equal(definition.match({ ...event, data: { message: { content: [] } } }), null)
  const state = definition.start({}, { event })
  const node = definition.buildViewNode({ state, id: '8', key: 'k8' })
  assert.equal(node.anchorSeq, 8)
  assert.equal(node.data.visual, event.data.meta.learnVisual)
  for (const key of ['learn_map', 'learn_note', 'learn_review', 'learn_visual', 'ingest_material', 'material_list', 'material_read', 'material_search', 'material_preread', 'learn_terminal_list', 'learn_terminal_read']) {
    const row = slots.get(key)
    assert.match(render(row, { phase: 'call' }), /…/)
    const block = { content: [{ type: 'text', text: 'Recorded\nPrivate assessment' }] }
    const html = render(row, { phase: 'result', block })
    assert.match(html, /<span>[^<]+<\/span>/)
    assert.doesNotMatch(html, /Recorded|Private assessment/)
    assert.match(render(row, { phase: 'result', block: { ...block, isError: true } }), /这次没跑成/)
  }
})

test('resume is first and contains the phenomenon, last action, next step and artifact without exposing the hint', () => {
  const html = render(MapView, { doc: { view: map }, locale: 'zh' })
  assert.ok(html.indexOf('接着上次学') < html.indexOf('我的目标'))
  for (const value of [resume.headline, resume.lastAccomplished, resume.nextStep, resume.artifacts[0], '上次留的线索', '用得顺 · 自评', '30 秒复习']) {
    assert.ok(html.includes(value), value)
  }
  assert.doesNotMatch(html, /Hidden hint|PRIVATE/)
  const archived = { ...map, resume: null, chapters: [{ ...map.chapters[0], kps: [{ ...kp, verified: true }] }] }
  const english = render(MapView, { doc: { view: archived }, t: en })
  const active = { ...archived, stats: { ...archived.stats, current: { id: kp.id, title: kp.title } } }
  const todos = { id: 'todos', kind: 'todos', editor: createDraftRegistry().forSession('s') }
  assert.match(render(MapView, { doc: { view: active }, todos, t: en }), /data-action="to-todos"/)
  assert.doesNotMatch(english, /data-action="to-todos"/)
  assert.match(english, /Fluent/)
  assert.doesNotMatch(english, /Pick up where|Self-rated/)
  assert.match(render(MapView, { doc: { view: null }, t: en }), /What would you like to tackle first/)
})

test('map writes are restricted to the edited fields and never echo tutor-owned state', () => {
  const draft = mapDraft(map)
  assert.deepEqual(mapPatch(map, draft), {})
  draft.goal = 'A different goal'
  assert.deepEqual(mapPatch(map, draft), { goal: draft.goal })
  draft.chapters[0].kps[0].status = 'exploring'
  const patch = mapPatch(map, draft)
  assert.doesNotMatch(JSON.stringify(patch), /resume|learner|verified|freshness|statusSource|stats/)
  const editor = render(MapView, { doc: { view: map, draft } })
  assert.match(editor, /A different goal/)
  assert.match(editor, /data-action="save-map"/)
})

test('notes fall back to an active topic after the selected or resumed node was removed', () => {
  const course = { ...map, chapters: [{ kps: [{ id: 'skip', status: 'skipped' }, { id: 'new' }, { id: 'other' }] }] }
  assert.equal(currentTopic(course, 'a'), 'new')
  assert.equal(currentTopic(course, 'a', true), 'a')
  assert.equal(currentTopic(undefined, 'a', true), 'a')
  assert.equal(currentTopic(course, undefined, true), 'new')
  assert.equal(currentTopic(course, 'other'), 'other')
  assert.equal(currentTopic({ ...course, chapters: [] }, 'a'), undefined)
  assert.equal(currentTopic({ ...course, stats: { current: { id: 'other' } } }, 'a'), 'other')
})

const note = {
  ...kp, kpId: 'a', intuition: 'First draft',
  entries: [
    { id: '1', text: 'One', kind: 'aha', source: 'm-ab12#3', at: 'historical' },
    { id: '2', text: 'Two', kind: 'work' }, { id: '3', text: 'Three', kind: 'work' },
  ],
  legacyArchive: {
    models: [{ heading: 'Origin', statement: 'Old statement', history: [{ text: 'Earlier words' }], examples: [{ input: 'A', output: 'B' }] }],
    facts: [{ prompt: 'Question', answer: 'Historic fact' }],
  },
}
test('learning records preserve sources, criteria and archives without an independent editor', () => {
  const doc = { base: { revision: 'v1' }, view: note, pages: new Map() }
  const html = render(NotesView, { doc, course: map })
  assert.match(html, /<details class="la-sheet la-archive">/)
  for (const value of ['Count guests', 'm-ab12#3', 'Earlier words', 'A → B', 'Historic fact', '导出 .md']) assert.ok(html.includes(value), value)
  assert.doesNotMatch(html, /<textarea|save-note|add-entry|remove-entry|to-notes/)
  assert.match(html, /First draft/)
  assert.match(html, /data-action="export-course"/)
  // An old response may include a file path. It must not change the save action.
  const legacy = render(NotesView, { doc: { ...doc, base: { ...doc.base, link: { workspaceId: 'old', path: 'SQL.md' } } },
    course: map, notes: { kind: 'notes', id: 'other', editor: createDraftRegistry().forSession('s') } })
  assert.match(legacy, /data-action="to-notes"/)
  assert.doesNotMatch(legacy, /SQL\.md|open-linked|choose-link|confirmLink|batch-export/)

  const resolvedNote = { ...note, sourceLabels: { 'm-ab12#3': '《SQL 指南》 · 聚合函数' } }
  const resolvedHtml = render(NotesView, { doc: { base: { revision: 'v1' }, view: resolvedNote, pages: new Map() }, course: map })
  assert.match(resolvedHtml, /class="la-source-chip"[^>]*>《SQL 指南》 · 聚合函数<\/span>/)
  assert.match(resolvedHtml, /class="la-muted la-source-hint">《SQL 指南》 · 聚合函数<\/small>/)

  const resolvedMap = {
    ...map,
    resources: [{ title: '参考材料', url: 'm-ab12#3', note: '' }],
    sourceLabels: { 'm-ab12#3': '《SQL 指南》 · 聚合函数' },
  }
  const mapHtml = render(MapView, { doc: { base: { revision: 'v1' }, view: resolvedMap } })
  assert.ok(mapHtml.includes('《SQL 指南》 · 聚合函数'), 'MapView resources should render resolved material title')
  assert.ok(!mapHtml.includes('<p>m-ab12#3</p>'), 'MapView resources should not render raw material block ID')
})

test('panes share map drafts within a session and clear all read-only records after closure', () => {
  const registry = createDraftRegistry()
  let warn
  const stop = registry.listen({
    addEventListener(name, listener) { assert.equal(name, 'beforeunload'); warn = listener },
    removeEventListener(name, listener) { assert.equal(listener, warn); warn = undefined },
  })
  function unloadBlocked() {
    let prevented = false
    warn({ preventDefault() { prevented = true } })
    return prevented
  }
  const pane = registry.forSession('s')
  const sibling = registry.forSession('s')
  const close = pane.subscribe(() => {})
  let changes = 0
  const closeSibling = sibling.subscribe(() => changes++)
  const base = { revision: 'old', view: map }
  const draft = { ...mapDraft(map), goal: 'private' }
  pane.dispatch('note', 'a', { type: 'read', base: { revision: 'a', view: note } })
  assert.equal(unloadBlocked(), false)
  pane.dispatch('map', 'map', { type: 'read', base })
  pane.dispatch('map', 'map', { type: 'edit', draft })
  pane.setClueSeen('clue')
  close()
  assert.equal(changes, 4)
  assert.equal(sibling.snapshot().map.get('map').draft, draft)
  assert.equal(sibling.snapshot().map.get('map').base, base)
  assert.equal(sibling.snapshot().note.get('a').base.view, note)
  for (const other of [registry.forSession('other'), registry.forSession('s', '/other'), createDraftRegistry().forSession('s')]) {
    assert.equal(other.snapshot().note.size, 0)
    assert.equal(other.snapshot().map.size, 0)
    assert.equal(other.snapshot().clueSeen, null)
  }
  closeSibling()
  assert.ok(unloadBlocked())
  const reopened = registry.forSession('s')
  const done = reopened.subscribe(() => {})
  assert.equal(reopened.snapshot().clueSeen, 'clue')
  assert.equal(reopened.snapshot().note.size, 0)
  assert.equal(reopened.snapshot().map.size, 1)
  assert.equal(reopened.snapshot().map.get('map').base.view, undefined)
  const newer = { revision: 'new', view: { ...map, goal: 'remote' } }
  reopened.dispatch('map', 'map', { type: 'read', base: newer })
  const retained = reopened.snapshot().map.get('map')
  assert.equal(retained.draft, draft)
  assert.equal(retained.base.revision, 'old')
  assert.equal(retained.error.latest, newer)
  reopened.dispatch('map', 'map', { type: 'discard' })
  assert.equal(reopened.snapshot().map.get('map').base, newer)
  assert.equal(unloadBlocked(), false)
  done()
  stop()
  assert.equal(warn, undefined)
  assert.equal(registry.forSession('s').snapshot().clueSeen, null)
})

test('unmodified previews can be abandoned, while edits and unconfirmed transfers survive closing the pane', () => {
  for (const [item, protectedDraft] of [
    [{ dirty: false }, false],
    [{ dirty: true }, true],
    [{ busy: true }, true],
    [{ reason: 'unknown', blocked: true }, true],
    [{ reason: 'unknown', blocked: false }, true],
  ]) {
    const registry = createDraftRegistry()
    const target = new EventTarget()
    const stop = registry.listen(target)
    const blocked = () => !target.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    const editor = registry.forSession('one')
    const close = editor.subscribe(() => {})
    const draft = { name: 'SQL.md', markdown: 'Review this' }
    editor.setHandoff('copy', { draft, ...item })
    assert.equal(blocked(), protectedDraft)
    close()
    assert.equal(blocked(), protectedDraft)
    const reopened = registry.forSession('one')
    assert.equal(reopened.snapshot().handoffs.get('copy')?.draft, protectedDraft ? draft : undefined)
    reopened.setHandoff('copy', null)
    assert.equal(blocked(), false)
    stop()
  }
})

test('saves that settle after closing the last pane clear or retain only the intended draft', () => {
  for (const type of ['saved', 'failed']) {
    const registry = createDraftRegistry()
    const pane = registry.forSession('s')
    const close = pane.subscribe(() => {})
    const base = { revision: 'old', view: map }
    const draft = mapDraft(map)
    draft.goal = 'Local goal'
    pane.dispatch('map', 'map', { type: 'read', base })
    pane.dispatch('map', 'map', { type: 'edit', draft })
    pane.dispatch('map', 'map', { type: 'saving' })
    close()
    pane.dispatch('map', 'map', { type, base, error: new Error('offline') })
    const restored = registry.forSession('s').snapshot().map.get('map')
    if (type === 'saved') assert.equal(restored, undefined)
    else {
      assert.equal(restored.draft, draft)
      assert.equal(restored.busy, false)
      assert.deepEqual(restored.base, { revision: 'old' })
    }
  }
})

test('a removed course conflicts with a restored draft until the learner accepts the empty map', () => {
  const pending = { base: { revision: 'old' }, draft: mapDraft(map) }
  const retained = changeDocument(pending, { type: 'read', base: null })
  assert.equal(retained.error.latest, null)
  assert.equal(retained.draft, pending.draft)
  assert.deepEqual(changeDocument(retained, { type: 'discard' }), { base: null })
})

test('an HTTP 409 or background refresh retains the map draft and old revision until explicit reload', async t => {
  const view = map
  const latest = { revision: 'new', view }
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    ok: false, error: { code: 'REVISION_CONFLICT', latest, message: 'Conflict' },
  }, { status: 409 }))
  const error = await request('map/save', 's').catch(e => e)
  const pending = { base: { revision: 'old', view }, draft: { text: 'unsaved' } }
  for (const action of [{ type: 'failed', error }, { type: 'read', base: latest }]) {
    const retained = changeDocument(pending, action)
    assert.equal(retained.draft, pending.draft)
    assert.equal(retained.base.revision, 'old')
    assert.match(errorLabel(retained.error, en), /draft is intact/)
    assert.deepEqual(changeDocument(retained, { type: 'discard' }), { base: latest })
  }
  for (const code of ['NOTE_LIMIT_EXCEEDED', 'MAP_LIMIT_EXCEEDED']) assert.match(errorLabel({ code }, en), /180 KB/)
})

test('visual payloads are revalidated before rendering, including malicious fields and literal snippets', () => {
  const visual = {
    kind: 'simulate', title: 'Counter', scope: 'Single step', initial: 'a', highlightDiff: true,
    states: [{ id: 'a', label: 'Idle', output: 'Zero' }, { id: 'b', label: 'Ready', output: 'One' }],
    inputs: [{ id: 'increase', label: 'Increment', type: 'number', min: 0, max: 2, initial: 0 }],
    transitions: [{ from: 'a', to: 'b', label: 'Next', when: [{ input: 'increase', op: 'gt', value: 0 }] }],
  }
  assert.match(render(VisualCard, { visual }), /type="range".*Zero.*推演一步/s)
  assert.match(render(VisualCard, { visual: { ...visual, script: 'run()' } }), /没法显示/)
  for (let count = 2; count <= 4; count++) {
    const columns = Array.from({ length: count }, (_, i) => ({ id: 'c' + i, label: 'Column ' + i, excerpt: '<img onerror=x>' }))
    const compare = { kind: 'compare', mode: 'side_by_side', title: 'Contrast', columns,
      dimensions: [{ label: 'Cost', cells: columns.map(c => c.label) }], takeaway: 'Summary' }
    const html = render(VisualCard, { visual: compare })
    assert.equal(html.match(/<td>/g).length, count * 2)
    assert.match(html, /&lt;img onerror=x&gt;/)
    assert.doesNotMatch(html, /<img /)
  }
  const concepts = {
    kind: 'compare', mode: 'concepts', title: 'Sets', left: 'A', right: 'B', relation: 'subset',
    features: [{ feature: 'Set', left: 'First', right: 'Second' }],
    examples: [{ input: '1', left: true, right: true, reason: 'Both' }, { input: '2', left: false, right: true, reason: 'B only' }],
  }
  assert.match(render(VisualCard, { visual: concepts, t: en }), /A is a subset of B/)
})

test('a live status read updates replayed daily counts without shadowing later tool results', () => {
  const replay = { due: 0 }
  const live = { sessionId: 'one', projection: replay, value: { due: 2 } }
  assert.equal(currentStats('one', replay, live).due, 2)
  assert.equal(currentStats('one', { due: 0 }, live).due, 0)
  assert.equal(currentStats('two', replay, live).due, 0)
  assert.equal(currentStats('one', replay, { ...live, value: null }), null)
})

test('the review chip appears only for due learner sessions and respects the live editor revision', () => {
  const input = { phase: 'plain', draft: '', attachmentIds: [], draftRev: 7 }
  const sent = []
  const props = {
    useProjection: key => key === 'agentPreset' ? 'learn-tutor' : { due: 2 },
    useSession: selector => selector({ sessionId: 'one' }), useInput: selector => selector(input), useAccess: () => true,
    inputActions: { insertText: (text, span) => span.draftRev === input.draftRev && sent.push(text), submit: () => sent.push('submit') },
  }
  const Chip = slots.get('conversation.composer.dock')
  assert.match(render(Chip, props), /今日待复习 2 项/)
  assert.equal(render(Chip, { ...props, useProjection: k => k === 'agentPreset' ? 'learn-tutor' : { due: 0 } }), '')
  assert.equal(render(Chip, { ...props, useProjection: () => 'standard' }), '')
  assert.match(render(Chip, { ...props, useAccess: () => false }), /disabled/)
  const prompt = usePrompt(props)
  prompt('warmup')
  input.draftRev++
  prompt('stale')
  assert.deepEqual(sent, ['warmup', 'submit'])
  for (const values of [{ draft: 'mine' }, { draft: ' ' }, { attachmentIds: ['id'] }, { phase: 'sending' }, { occurrences: [{}] }]) {
    assert.equal(emptyRevision({ ...input, ...values }), null)
  }
  input.draft = 'mine'
  assert.doesNotMatch(render(Chip, props), /disabled/)
  assert.equal(slots.has('conversation.hero.options'), false)
  usePrompt(props)('next')
  assert.deepEqual(sent, ['warmup', 'submit', '\nnext'])
  input.attachmentIds = ['image']
  input.draft = ''
  usePrompt(props)('another')
  assert.deepEqual(sent, ['warmup', 'submit', '\nnext', 'another'])
  input.attachmentIds = []
  usePrompt(props)('correct', false)
  assert.deepEqual(sent.slice(-2), ['another', 'correct'])
  assert.doesNotMatch(errorLabel({ code: 'INVALID_REQUEST', message: 'raw_error' }, en), /raw_error/)
})

test('topics badge, overview panel, localized error mapping and live stats refresh work end to end', async () => {
  assert.equal(slots.has(TOPICS_PANEL_ID), true)
  assert.equal(slots.has('sidebar.panellist'), true)
  assert.equal(slots.has('sidebar.panellist.trailing'), true)

  const makeStaticStore = data => ({
    getSnapshot: () => ({ data, dueTopics: data?.dueTopics ?? 0, dueTotal: data?.dueTotal ?? 0, topics: data?.topics ?? [], loading: false, loaded: true, error: null }),
    subscribe: () => () => {},
    ensureLoaded: () => Promise.resolve(data),
    refresh: () => Promise.resolve(data),
  })

  assert.equal(render(TopicsTrailingBadge, { wide: true, store: makeStaticStore({ dueTopics: 0, topics: [] }) }), '')
  const compactBadge = render(TopicsTrailingBadge, { wide: false, store: makeStaticStore({ dueTopics: 12, topics: [] }) })
  assert.match(compactBadge, /data-compact="true"/)
  assert.match(compactBadge, />9\+</)
  assert.match(compactBadge, /12 个主题待复习/)
  const wideBadge = render(TopicsTrailingBadge, { wide: true, store: makeStaticStore({ dueTopics: 120, topics: [] }) })
  assert.doesNotMatch(wideBadge, /data-compact/)
  assert.match(wideBadge, />99\+</)

  const sample = {
    dueTopics: 1,
    dueTotal: 2,
    topics: [
      {
        topicId: '11111111-1111-1111-1111-111111111111',
        name: 'SQL',
        courseName: 'SQL Analytics',
        mastered: 1,
        total: 3,
        due: 2,
        next: { kind: 'review' },
        resume: { id: 'joins', title: 'Outer Joins' },
      },
      {
        topicId: '22222222-2222-2222-2222-222222222222',
        name: 'Legacy Topic',
        courseName: null,
        mastered: 0,
        total: 0,
        due: 0,
        next: { kind: 'plan' },
        error: 'MIGRATION_REQUIRED',
      },
    ],
  }
  const panelHtml = render(TopicsPanel, { store: makeStaticStore(sample) })
  assert.match(panelHtml, /class="la-topics-panel la-overview"/)
  assert.match(panelHtml, /role="tablist"/)
  assert.match(panelHtml, /role="tabpanel"/)
  assert.match(panelHtml, /进入复习/)
  assert.match(panelHtml, /上次停在：Outer Joins/)
  assert.match(panelHtml, /需要迁移/)
  assert.match(panelHtml, /data-topic-id="22222222-2222-2222-2222-222222222222"[\s\S]*?data-action="open-topic" disabled=""/)

  assert.equal(formatTopicError(Object.assign(new Error('A topic with this name already exists.'), { code: 'DUPLICATE_TOPIC' }), t), '已经有同名主题了，换一个名字吧。')
  assert.equal(formatTopicError(Object.assign(new Error('A topic with this name already exists.'), { code: 'INVALID_REQUEST' }), t), '已经有同名主题了，换一个名字吧。')
  assert.equal(formatTopicError(Object.assign(new Error('Topic name must be 1–120 characters'), { code: 'INVALID_REQUEST' }), t), '主题名称长度要在 1–120 个字符之间哦。')
  assert.equal(formatTopicError(Object.assign(new Error('Topic name is required.'), { code: 'EMPTY_TITLE' }), en), 'Give it a name first.')
  assert.equal(formatTopicError(Object.assign(new Error('Internal failure detail'), { code: 'STORE_UNAVAILABLE' }), t), '学习记录暂时打不开，刷新一下试试。')

  let listCalls = 0
  let currentDue = 1
  const store = createTopicsStore(async action => {
    assert.equal(action, 'topics/list')
    listCalls += 1
    return { dueTopics: currentDue, dueTotal: currentDue, topics: [] }
  })
  await store.ensureLoaded()
  assert.equal(store.getSnapshot().dueTopics, 1)
  assert.equal(listCalls, 1)

  let statsSnap = { due: 1, mastered: 0, total: 2 }
  const statsListeners = new Set()
  const cleanups = []
  registerTopicsPanel({
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    sidebarRight: {
      mounted: { getSnapshot: () => 'tutor-1', subscribe: () => () => {} },
    },
    sessions: {
      binding: id => id === 'tutor-1' ? {
        session: {
          projections: {
            faceOf: key => key === 'learn-anything/stats' ? {
              getSnapshot: () => statsSnap,
              subscribe: fn => { statsListeners.add(fn); return () => statsListeners.delete(fn) },
            } : null,
          },
        },
      } : null,
    },
  }, { slot: () => {}, t, store })

  currentDue = 0
  statsSnap = { due: 0, mastered: 1, total: 2 }
  for (const notify of statsListeners) notify()
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(store.getSnapshot().dueTopics, 0)
  assert.equal(listCalls, 2)
  for (const cleanup of cleanups) cleanup()
})

test('registerTopicsPanel cleans up Cordis traceable proxies and refreshes on stats change during initial load', async () => {
  let mountedUnsubbed = 0
  let listUnsubbed = 0
  const statsListeners = new Set()
  const injectCleanups = []
  const rootCleanups = []

  const wrapFresh = target => new Proxy(target, { get: (obj, prop) => obj[prop] })
  const navigation = []
  const rawUi = { openSession: id => navigation.push(id) }
  const rawSidebar = {
    openTab: () => navigation.push('forced-open'),
    mounted: {
      getSnapshot: () => 'tutor-proxy',
      subscribe: () => () => { mountedUnsubbed += 1 },
    },
  }
  let faceStats = { due: 0, mastered: 0, total: 1 }
  const rawSessions = {
    list: {
      getSnapshot: () => ({ projectionsBySession: {} }),
      subscribe: () => () => { listUnsubbed += 1 },
    },
    binding: id => id === 'tutor-proxy' ? {
      session: {
        projections: {
          faceOf: key => key === 'learn-anything/stats' ? {
            getSnapshot: () => faceStats,
            subscribe: fn => { statsListeners.add(fn); return () => statsListeners.delete(fn) },
          } : null,
        },
      },
    } : null,
  }

  let fetchCalls = 0
  let resolveFirst
  const firstPending = new Promise(resolve => { resolveFirst = resolve })
  const store = createTopicsStore(async (_action, _body, signal) => {
    fetchCalls += 1
    if (fetchCalls === 1) {
      await firstPending
      if (signal?.aborted) throw new Error('aborted')
      return { dueTopics: 0, dueTotal: 0, topics: [] }
    }
    return { dueTopics: 1, dueTotal: 1, topics: [] }
  })

  const ctx = {
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') rootCleanups.push(cleanup)
    },
    inject(deps, fn) {
      const scope = {
        get uiWorkspace() { return wrapFresh(rawUi) },
        get sidebarRight() { return wrapFresh(rawSidebar) },
        get sessions() { return wrapFresh(rawSessions) },
        effect(effectFn) {
          const cleanup = effectFn()
          if (typeof cleanup === 'function') injectCleanups.push(cleanup)
        },
      }
      void deps
      fn(scope)
    },
  }

  const { onEnterSession } = registerTopicsPanel(ctx, { slot: () => {}, t, store })
  onEnterSession('tutor-proxy')
  const initialLoad = store.ensureLoaded()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(store.getSnapshot().loading, true)
  assert.equal(store.getSnapshot().loaded, false)
  // Trigger a stats update while the very first topics/list fetch is still in flight
  faceStats = { due: 1, mastered: 0, total: 1 }
  rawSessions.list.getSnapshot = () => ({ projectionsBySession: { 'tutor-proxy': { values: { 'learn-anything/stats': { due: 1, mastered: 0, total: 1 } } } } })
  for (const notify of statsListeners) notify()
  await new Promise(resolve => setTimeout(resolve, 150))
  resolveFirst()
  await initialLoad
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(fetchCalls >= 2, `expected follow-up refresh during initial load, got ${fetchCalls}`)
  assert.equal(store.getSnapshot().dueTopics, 1)

  assert.deepEqual(navigation, ['tutor-proxy'], 'Entering a topic must preserve the collapsed map')
  for (const cleanup of injectCleanups) cleanup()
  assert.equal(mountedUnsubbed, 1)
  assert.equal(listUnsubbed, 1)
  for (const cleanup of rootCleanups) cleanup()
  store.dispose()
})

test('fetchSharedStatus deduplicates concurrent reads, isolates caller aborts and refetches after settlement', async t => {
  let fetchCalls = 0
  let releaseFirst
  let nextPayload = { due: 2 }
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls += 1
    if (fetchCalls === 1) {
      await new Promise(resolve => { releaseFirst = resolve })
    }
    return Response.json({ ok: true, value: nextPayload })
  })

  const firstAbort = new AbortController()
  const secondAbort = new AbortController()
  const first = fetchSharedStatus('session-shared', firstAbort.signal)
  const second = fetchSharedStatus('session-shared', secondAbort.signal)
  assert.equal(fetchCalls, 1)

  firstAbort.abort(new DOMException('Caller cancelled', 'AbortError'))
  await assert.rejects(first, { name: 'AbortError' })

  releaseFirst()
  const settled = await second
  assert.deepEqual(settled, { due: 2 })
  assert.equal(fetchCalls, 1)

  nextPayload = { due: 5 }
  const fresh = await fetchSharedStatus('session-shared')
  assert.deepEqual(fresh, { due: 5 })
  assert.equal(fetchCalls, 2)
})

test('TopicsPanel renders retry-topics instead of empty-new-topic when initial load fails', () => {
  const errorStore = {
    getSnapshot: () => ({
      data: null,
      dueTopics: 0,
      dueTotal: 0,
      topics: [],
      loading: false,
      loaded: false,
      error: Object.assign(new Error('fail'), { code: 'STORE_UNAVAILABLE' }),
    }),
    subscribe: () => () => {},
    ensureLoaded: () => Promise.resolve(null),
    refresh: () => Promise.resolve(null),
  }
  const html = render(TopicsPanel, { initialData: null, store: errorStore })
  assert.match(html, /data-action="retry-topics"/)
  assert.doesNotMatch(html, /data-action="empty-new-topic"/)
})

const batch2Zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
const batch2T = (key, args = {}) => translate(batch2Zh, key, args)

test('MapView renders verified stale state when verified and needsRefresh are true', () => {
  const staleMap = {
    ...map,
    resume: null,
    chapters: [{ ...map.chapters[0], kps: [{ ...kp, verified: true, needsRefresh: true }] }],
  }
  const html = render(MapView, { doc: { view: staleMap }, t: batch2T })
  assert.match(html, /class="[^"]*\bla-stale\b[^"]*"/)
  assert.match(html, /已掌握 · 待复习/)
})

test('NotesView renders learning evidence section with activeDifficulty and recent summaries', () => {
  const evidencedNote = {
    ...note,
    capability: {
      peakLevel: 2,
      lastLevel: 2,
      verified: false,
      lastKind: 'independent',
      lastAt: '2026-04-12T00:00:00Z',
      lastIndependentAt: '2026-04-12T00:00:00Z',
      activeDifficulty: '容易混淆 COUNT(*) 与 COUNT(列)',
    },
    evidence: [
      { id: 'e1', at: '2026-04-11T00:00:00Z', kind: 'guided', source: 'tutor_observation', assistance: 'hint', level: 1, recall: 'none', summary: '提示后区分 NULL' },
      { id: 'e2', at: '2026-04-12T00:00:00Z', kind: 'independent', source: 'tutor_observation', assistance: 'none', level: 2, recall: 'none', summary: '独立写出订单计数 SQL' },
    ],
  }
  const html = render(NotesView, { doc: { base: { revision: 'v1' }, view: evidencedNote, pages: new Map() }, course: map, t: batch2T })
  assert.match(html, /class="[^"]*\bla-evidence\b[^"]*"/)
  assert.ok(html.includes('容易混淆 COUNT(*) 与 COUNT(列)'))
  assert.ok(html.includes('提示后区分 NULL'))
  assert.ok(html.includes('独立写出订单计数 SQL'))
})

test('ApprenticeCard renders warning when unaudited, refine/verify actions by state, and record action when provided', () => {
  const baseApprentice = {
    kpId: 'a',
    kpTitle: 'COUNT 与 NULL',
    mode: 'apprentice',
    source: 'note',
    task: 'amount 列依次是 10、NULL、20。',
    steps: [{ text: 'COUNT(列) 跳过 NULL', basis: 'note', quote: '跳过 NULL' }],
    answer: '2',
    confidence: 'high',
    unsupported: [],
    questions: [],
    must: [],
    consider: [],
    audited: true,
  }
  const unauditedHtml = render(ApprenticeCard, { data: { ...baseApprentice, audited: false }, prompt: () => {}, t: batch2T })
  assert.match(unauditedHtml, /class="[^"]*\bla-apprentice-warn\b[^"]*"/)

  const stuckHtml = render(ApprenticeCard, { data: { ...baseApprentice, must: ['补充 NULL 的处理'] }, prompt: () => {}, onOpenRecord: () => {}, t: batch2T })
  assert.match(stuckHtml, /data-action="apprentice-refine"/)
  assert.match(stuckHtml, /data-action="apprentice-record"/)

  const clearHtml = render(ApprenticeCard, { data: baseApprentice, prompt: () => {}, t: batch2T })
  assert.match(clearHtml, /data-action="apprentice-verify"/)
  assert.doesNotMatch(clearHtml, /data-action="apprentice-record"/)
})
