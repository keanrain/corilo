import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Context } from '@deepseek-ai/cordis'
import * as learnHost from '../src/host/index.js'
import { apply, Config, executeReviewCommand } from '../src/host/index.js'
import { paths, writeJson } from '../src/host/store.js'
import { readMapSnapshot, readNoteSnapshot } from '../src/host/model.js'
import { conceptNames, createDraftRegistry, currentTopic } from '../src/client/api.js'

const require = createRequire(import.meta.url)
const jsx = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context)
    const source = transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'jsx' }).code
    return { format: 'module', shortCircuit: true, source }
  },
})
const {
  DocumentStudyAction, SelectionProbeAction, insertIntoComposer, isTutorSessionId, reviewOptions,
} = await import('../src/client/native-integrations.jsx')
const {
  CopyNote, DetachedCopies, OtherPlanDrafts, PlanStep, buildPlanTaskBody, checkCopy, commitHandoff, createRequestId, destinationId, noteName, editPlanDraft, openDestination, resolveServiceUrl,
} = await import('../src/client/handoff.jsx')
const { MapView } = await import('../src/client/map.jsx')
const { NotesView } = await import('../src/client/notes.jsx')
jsx.deregister()

const zhDict = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
const enDict = JSON.parse(readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8'))
const translate = (dict, key, args = {}) => dict[key].replace(/\{(\w+)\}/g, (_, k) => args[k])
const zh = (key, args) => translate(zhDict, key, args)
const en = (key, args) => translate(enDict, key, args)
const render = (Component, props) => renderToStaticMarkup(createElement(Component, { t: zh, ...props }))

async function hostFixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-review-cmd-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const tools = new Map()
  const commands = new Map()
  const disposers = []
  const session = { id: 'tutor-1', header: { cwd, agentPreset: 'learn-tutor' }, seq: 0, eventAt: () => null }
  const ctx = {
    get: key => ctx[key],
    tools: { register: tool => tools.set(tool.name, tool), guard() {} },
    systemPrompt: { section() {} },
    sessionProjections: { register() {} },
    commands: {
      register(def) {
        commands.set(def.name, def)
        return () => commands.delete(def.name)
      },
    },
    logger: () => ({ warn() {} }),
    effect(setup) {
      const dispose = setup()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    inject(keys, setup) { if (keys.every(key => ctx[key])) setup(ctx) },
  }
  await apply(ctx, Config({}))
  const disposeAll = () => { while (disposers.length) disposers.pop()() }
  t.after(disposeAll)
  let seq = 0
  const callTool = (name, args) => tools.get(name).execute(args, {
    agent: { session }, callId: 'cmd-' + ++seq, signal: new AbortController().signal,
  })
  return { cwd, session, commands, callTool, disposeAll }
}

test('a historical chat card reads its original record even after removal and cannot start a handoff', async t => {
  const { cwd, callTool } = await hostFixture(t)
  const point = { id: 'internal-old', title: 'Counting visitors' }
  const remaining = { id: 'internal-other', title: 'Empty tables' }
  const course = kps => ({ action: 'save', goal: 'SQL', chapters: [{ title: 'Counts', kps }] })
  await callTool('learn_map', course([point, remaining]))
  await callTool('learn_note', { action: 'save', kpId: point.id, intuition: 'Include guest orders.' })
  const previous = await readMapSnapshot(cwd)
  const cached = await readNoteSnapshot(cwd, point.id)
  await callTool('learn_map', { ...course([remaining]), expected: previous.revision })
  const current = await readMapSnapshot(cwd)
  const id = currentTopic(current.view, point.id, true)
  assert.equal(id, point.id)
  const original = await readNoteSnapshot(cwd, id)
  assert.equal(original.detached, true)
  // Either the note or the map can finish reloading first.
  for (const [snapshot, map] of [[original, previous], [cached, current], [original, current]]) {
    const html = render(NotesView, {
      course: map.view, doc: { base: snapshot, view: snapshot.view, pages: new Map() },
      notes: { kind: 'notes', id: 'library' }, correct() {}, prompt() {}, preview: 1,
    })
    assert.match(html, /data-record="detached"/)
    assert.match(html, /<h2>Counting visitors<\/h2>/)
    assert.match(html, /Include guest orders\./)
    assert.match(html, /data-action="export"/)
    assert.doesNotMatch(html, /Empty tables|<select|internal-|to-notes|teach-apprentice|correct-record|export-course/)
  }
})

test('duplicate concept names retain chapter and position through selection, prompts and record lookup', async t => {
  const { cwd, callTool } = await hostFixture(t)
  const concept = id => ({ id, title: 'Counting' })
  await callTool('learn_map', { action: 'save', goal: 'SQL', chapters: [
    { title: 'Queries', kps: [concept('internal-a'), concept('internal-b')] },
    { title: 'Queries', kps: [concept('internal-c'), { id: 'internal-d', title: 'Sorting' }] },
  ] })
  const { view } = await readMapSnapshot(cwd)
  for (const [i, id] of ['internal-a', 'internal-b', 'internal-c'].entries()) {
    await callTool('learn_note', { action: 'save', kpId: id, intuition: 'Record ' + i })
  }
  // Capture the actual button callbacks during server render; no model is involved.
  const actions = new Map()
  const create = React.createElement
  t.mock.method(React, 'createElement', (type, props, ...children) => {
    if (props?.['data-action']) actions.set(props['data-action'], props.onClick)
    return create(type, props, ...children)
  })
  for (const translate of [zh, en]) {
    view.chapters[0].kps[1].freshness = 'due'
    const labels = conceptNames(view, translate)
    const options = reviewOptions(view, translate)
    assert.equal(options[0].id, 'internal-b')
    assert.equal(labels.get('internal-d'), 'Sorting')
    const expected = translate === zh
      ? ['第 1 章 Queries，第 1 个知识点', '第 1 章 Queries，第 2 个知识点', '第 2 章 Queries，第 1 个知识点']
      : ['Chapter 1 – Queries, concept 1', 'Chapter 1 – Queries, concept 2', 'Chapter 2 – Queries, concept 1']
    view.chapters[0].kps[1].freshness = 'fresh'
    for (const [index, position] of expected.entries()) {
      const option = options.find(item => item.label.includes(position))
      const messages = []
      const prompt = text => messages.push(text)
      actions.clear()
      const map = render(MapView, { doc: { view }, t: translate, prompt, reviewTarget: option.id })
      assert.ok(map.includes(option.label))
      actions.get('review')()
      const snapshot = await readNoteSnapshot(cwd, option.id)
      const record = render(NotesView, { t: translate, course: view, prompt,
        correct: title => prompt(translate('prompt.correctRecord', { title })),
        doc: { view: snapshot.view, base: snapshot, pages: new Map() },
      })
      assert.ok(record.includes('<h2>' + option.label + '</h2>'))
      assert.ok(record.includes('Record ' + index))
      actions.get('teach-apprentice')()
      actions.get('correct-record')()
      assert.equal(messages.length, 3)
      for (const message of messages) {
        assert.ok(message.includes('Counting') && message.includes(position))
        assert.doesNotMatch(message, /internal-|learn_apprentice/)
      }
    }
  }
})

test('host /review registers dynamically without input schema and rejects subagents or missing stores', async t => {
  const { cwd, session, commands, disposeAll } = await hostFixture(t)
  const def = commands.get('review')
  assert.ok(def, '/review must be registered when commands service is present')
  assert.equal(def.input, undefined)
  assert.match(def.description, /review/i)

  // Missing store on empty workspace must reject without initializing .learn/
  const missing = await def.handler({ agent: { session }, rawInput: '', signal: new AbortController().signal })
  assert.equal(missing.kind, 'error')
  assert.doesNotMatch(missing.text, new RegExp(cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  await assert.rejects(readFile(join(cwd, '.learn', 'learner.sqlite')), { code: 'ENOENT' })

  // Reject subagents, delegated sessions, and missing cwd
  for (const badSession of [
    null,
    { id: 's', header: {} },
    { id: 's', header: { cwd, origin: 'subagent' } },
    { id: 's', header: { cwd, delegationDepth: 1 } },
  ]) {
    const res = await def.handler({ agent: { session: badSession }, rawInput: '', signal: new AbortController().signal })
    assert.equal(res.kind, 'error')
    assert.match(res.text, /tutor workspace/i)
    assert.ok(!res.text.includes(cwd))
  }

  disposeAll()
  assert.equal(commands.has('review'), false)
})

test('host /review reports empty queue with next review date and summarizes top due items', async t => {
  const { cwd, session, callTool } = await hostFixture(t)
  const kps = Array.from({ length: 6 }, (_, i) => ({ id: `kp${i + 1}`, title: `Concept ${i + 1}` }))
  await callTool('learn_map', {
    action: 'save', goal: 'Master SQL', domain: 'conceptual',
    chapters: [{ title: 'Core', kps }],
  })

  // Course exists, no review cards scheduled yet
  const noCards = await executeReviewCommand(
    { agent: { session }, rawInput: '', signal: new AbortController().signal },
    () => new Date('2026-12-16T06:00:00Z'),
  )
  assert.equal(noCards.kind, 'success')
  assert.match(noCards.text, /All caught up/)

  // Schedule one future card -> All caught up with next review date
  await writeJson(paths(cwd).reviews, {
    version: 1,
    cards: {
      kp2: { kpId: 'kp2', card: { due: '2026-12-21T10:00:00.000Z', lapses: 0 } },
    },
  })
  const caughtUp = await executeReviewCommand(
    { agent: { session }, rawInput: '', signal: new AbortController().signal },
    () => new Date('2026-12-16T06:00:00Z'),
  )
  assert.equal(caughtUp.kind, 'success')
  assert.match(caughtUp.text, /All caught up/)
  assert.match(caughtUp.text, /2026-12-21/)
  assert.match(caughtUp.text, /Concept 2/)

  // Schedule 6 due cards -> lists count=6, top 5 ordered by earliest due date, plus overflow line
  const cards = {}
  const dueDates = [
    '2026-12-15T00:00:00.000Z',
    '2026-12-10T00:00:00.000Z',
    '2026-12-12T00:00:00.000Z',
    '2026-12-11T00:00:00.000Z',
    '2026-12-14T00:00:00.000Z',
    '2026-12-13T00:00:00.000Z',
  ]
  dueDates.forEach((due, i) => {
    cards[`kp${i + 1}`] = { kpId: `kp${i + 1}`, card: { due, lapses: 0 } }
  })
  await writeJson(paths(cwd).reviews, { version: 1, cards })
  const dueResult = await executeReviewCommand(
    { agent: { session }, rawInput: '', signal: new AbortController().signal },
    () => new Date('2026-12-16T06:00:00Z'),
  )
  assert.equal(dueResult.kind, 'success')
  assert.match(dueResult.text, /6 due/)
  assert.match(dueResult.text, /\.\.\. and 1 more due/)
  assert.ok(dueResult.text.indexOf('Concept 2') < dueResult.text.indexOf('Concept 4'))
  assert.ok(dueResult.text.indexOf('Concept 4') < dueResult.text.indexOf('Concept 3'))
  assert.doesNotMatch(dueResult.text, /kp[0-9]/)
  assert.ok(!dueResult.text.includes('Concept 1'), '6th due item should be truncated behind top 5')
  assert.ok(!dueResult.text.includes(cwd))
  // Aborted signal returns cancellation error without leaking cwd
  const aborted = new AbortController()
  aborted.abort()
  const abortedResult = await executeReviewCommand(
    { agent: { session }, rawInput: '', signal: aborted.signal },
    () => new Date('2026-12-16T06:00:00Z'),
  )
  assert.equal(abortedResult.kind, 'error')
  assert.match(abortedResult.text, /cancelled/i)
  assert.ok(!abortedResult.text.includes(cwd))

  // Corrupt sqlite database triggers catch path cleanly without leaking cwd
  await writeFile(join(cwd, '.learn', 'learner.sqlite'), 'not-a-valid-sqlite-file')
  const corruptResult = await executeReviewCommand(
    { agent: { session }, rawInput: '', signal: new AbortController().signal },
    () => new Date('2026-12-16T06:00:00Z'),
  )
  assert.equal(corruptResult.kind, 'error')
  assert.match(corruptResult.text, /unavailable/i)
  assert.ok(!corruptResult.text.includes(cwd))
})

test('host /review forwards decisionContext to surface Decision 2 confusable partners', async t => {
  const { cwd, session, callTool } = await hostFixture(t)
  const kps = Array.from({ length: 4 }, (_, i) => ({ id: `kp${i + 1}`, title: `Concept ${i + 1}` }))
  await callTool('learn_map', {
    action: 'save', goal: 'Master SQL', domain: 'conceptual',
    chapters: [{ title: 'Core', kps }],
  })
  for (const kp of kps) {
    const mapRead = await callTool('learn_map', { action: 'read' })
    const expected = /^expected=(\S+)/m.exec(mapRead.text)?.[1]
    await callTool('learn_map', { action: 'update', expected, kpId: kp.id, status: 'exploring' })
  }
  await writeJson(paths(cwd).reviews, {
    version: 1,
    cards: {
      kp1: { kpId: 'kp1', card: { due: '2026-12-10T00:00:00.000Z', lapses: 0 } },
      kp2: { kpId: 'kp2', card: { due: '2026-12-11T00:00:00.000Z', lapses: 0 } },
      kp3: { kpId: 'kp3', card: { due: '2026-12-12T00:00:00.000Z', lapses: 0 } },
      kp4: { kpId: 'kp4', card: { due: '2026-12-13T00:00:00.000Z', lapses: 0 } },
    },
  })

  const baseline = await executeReviewCommand(
    { agent: { session }, rawInput: '', signal: new AbortController().signal },
    () => new Date('2026-12-16T06:00:00Z'),
  )
  assert.equal(baseline.kind, 'success')
  assert.ok(!baseline.text.includes('建议对比复习'))

  let reviewDecideCalls = 0
  const decisionService = {
    async decide({ input, questions }) {
      reviewDecideCalls++
      const { candidates: pool } = JSON.parse(input)
      const answers = Object.fromEntries(
        Object.keys(questions).map((key, i) => [key, { score: pool[i].title === 'Concept 4' ? 3 : 0 }]),
      )
      return { answers }
    },
  }
  const decisionDue = await executeReviewCommand(
    { agent: { session }, rawInput: '', signal: new AbortController().signal },
    () => new Date('2026-12-16T06:00:00Z'),
    { config: { enabled: true }, service: decisionService },
  )
  assert.equal(decisionDue.kind, 'success')
  assert.equal(reviewDecideCalls, 1)
  assert.match(decisionDue.text, /建议对比复习 \/ Confusable partners:.*Concept 4/)
})

test('client bundle listens to command/executed for /review without shadowing host command and guards learn-tutor strictly', async () => {
  const bundle = readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8')
  let mod
  const slots = new Map()
  const decorations = new Map()
  const listeners = new Map()
  const disposers = []
  const openedTabs = []
  const documentStub = { head: { append() {} }, createElement: () => ({ dataset: {}, remove() {} }) }
  const windowStub = new EventTarget()
  windowStub.__ModuleLoader__ = { load: ({ factory }) => { mod = factory(require) } }
  const fetch = async (url, init) => {
    assert.equal(url, '/api/learn-anything/map/read')
    assert.equal(JSON.parse(init.body).sessionId, 'tutor-live')
    return { ok: true, json: async () => ({ ok: true, value: { view: { chapters: [{ title: 'SQL', kps: [
      { id: 'internal-a', title: 'COUNT' },
      { id: 'internal-b', title: 'AVG', freshness: 'due' },
      { id: 'internal-c', title: 'SUM', status: 'skipped' },
    ] }] } } }) }
  }
  runInNewContext(bundle, { window: windowStub, document: documentStub, fetch })

  const sessions = {
    binding(id) {
      if (id === 'tutor-live') {
        return {
          session: {
            getSnapshot: () => ({ removed: false, subagent: null }),
            projections: { faceOf: key => ({ getSnapshot: () => key === 'agentPreset' ? 'learn-tutor' : undefined }) },
          },
        }
      }
      if (id === 'tutor-sub') {
        return {
          session: {
            getSnapshot: () => ({ removed: false, subagent: { id: 'sub' } }),
            projections: { faceOf: () => ({ getSnapshot: () => 'learn-tutor' }) },
          },
        }
      }
      if (id === 'std-live') {
        return {
          session: {
            getSnapshot: () => ({ removed: false, subagent: null }),
            projections: { faceOf: () => ({ getSnapshot: () => 'standard' }) },
          },
        }
      }
      return undefined
    },
    list: {
      getSnapshot: () => ({
        byId: {
          'tutor-list': { id: 'tutor-list' },
          'sub-list': { id: 'sub-list', origin: 'subagent' },
          'removed-list': { id: 'removed-list', removed: true },
        },
        projectionsBySession: {
          'tutor-list': { values: { agentPreset: 'learn-tutor' } },
          'sub-list': { values: { agentPreset: 'learn-tutor' } },
          'removed-list': { values: { agentPreset: 'learn-tutor' } },
        },
      }),
    },
  }

  let mountedSession = 'tutor-live'
  const notifications = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(listener)
      return () => listeners.get(event)?.delete(listener)
    },
    get: key => ({
      sessions,
      contextMenus: { notify: (text, ok) => notifications.push({ text, ok }) },
      sidebarRight: {
        mounted: { getSnapshot: () => mountedSession },
        openTab: (kind, opts) => openedTabs.push({ kind, opts }),
      },
    }[key]),
    inject(keys, setup) {
      if (keys.includes('commandUi')) {
        setup({
          effect: fn => fn(),
          commandUi: {
            decorate(dec) {
              decorations.set(dec.name, dec)
              return () => decorations.delete(dec.name)
            },
          },
        })
      }
    },
    locale: {
      register() {},
      bind: () => (key, args) => zh(key, args),
      getSnapshot: () => ({ active: 'zh' }),
    },
    sidebarRightTabs: { register() {} },
    uiConversation: { events: { register() {} } },
    slots: {
      inject: (_, run) => run(),
      register({ name, key }, component) {
        slots.set(key || name, component)
      },
    },
  }

  mod.apply(ctx)

  const decoration = decorations.get('review')
  assert.equal(decoration.ui.kind, 'popupSelect')
  assert.equal(decoration.available({ sessionId: 'tutor-live' }), true)
  assert.equal(decoration.available({ sessionId: 'std-live' }), false)
  assert.match(decoration.ui.searchLabels().placeholder, /知识点/)
  const session = { sessionId: 'tutor-live' }
  assert.equal((await decoration.ui.options({ sessionId: 'std-live' })).length, 0)
  assert.equal((await decoration.ui.options(session, AbortSignal.abort())).length, 0)
  const options = await decoration.ui.options(session)
  assert.deepEqual(Array.from(options, item => item.label), ['AVG', 'COUNT'])
  assert.equal(options[0].detail, 'SQL')
  assert.equal(options[0].badge, '待复习')
  decoration.ui.onSelect(options[0], session)
  assert.equal(openedTabs.pop().opts.params.review, 'internal-b')
  mountedSession = 'std-live'
  decoration.ui.onSelect(options[0], session)
  assert.equal(openedTabs.length, 0)
  mountedSession = 'tutor-live'
  const execListeners = listeners.get('command/executed')
  assert.ok(execListeners && execListeners.size === 1, 'client must listen to command/executed')
  const emitExecuted = (sessionId, name, result) => {
    for (const fn of execListeners) fn(sessionId, name, result)
  }

  // Ignored for non-review commands, error results, and non-tutor / subagent / removed / unknown sessions
  emitExecuted('tutor-live', 'other', { kind: 'success' })
  emitExecuted('tutor-live', 'review', { kind: 'error' })
  emitExecuted('std-live', 'review', { kind: 'success' })
  emitExecuted('tutor-sub', 'review', { kind: 'success' })
  emitExecuted('sub-list', 'review', { kind: 'success' })
  emitExecuted('removed-list', 'review', { kind: 'success' })
  emitExecuted('unknown', 'review', { kind: 'success' })
  assert.equal(openedTabs.length, 0)

  // Guarded when user switched sidebarRight to another session while /review was in flight
  mountedSession = 'std-live'
  emitExecuted('tutor-live', 'review', { kind: 'success', text: 'Spaced review: 2 due' })
  assert.equal(openedTabs.length, 0, 'must not open corilo-learn when sidebarRight.mounted switched away')
  mountedSession = 'tutor-list'
  emitExecuted('tutor-live', 'review', { kind: 'success', text: 'Spaced review: 2 due' })
  assert.equal(openedTabs.length, 0, 'must not open corilo-learn when mounted session differs from event session')

  // Opens corilo-learn map tab for successful /review when sidebarRight.mounted matches sessionId
  mountedSession = 'tutor-live'
  emitExecuted('tutor-live', 'review', { kind: 'success', text: 'Spaced review: 2 due' })
  mountedSession = 'tutor-list'
  emitExecuted('tutor-list', 'review', { kind: 'success', text: 'All caught up!' })
  assert.equal(openedTabs.length, 2)
  assert.equal(openedTabs[0].kind, 'corilo-learn')
  assert.equal(openedTabs[0].opts.params.view, 'map')
  assert.equal(openedTabs[1].kind, 'corilo-learn')
  assert.equal(openedTabs[1].opts.params.view, 'map')

  assert.ok(slots.has('conversation.chat.selection-actions'))
  assert.ok(slots.has('sidebar.right.tab.document.actions'))
  // Registered slot wrappers pass ctx so contextMenus.notify fires from the bundle
  const selectionSlot = slots.get('conversation.chat.selection-actions')
  const selectionEl = selectionSlot({
    useSession: selector => selector({ sessionId: 'tutor-live', subagent: null, removed: false }),
    useProjection: key => key === 'agentPreset' ? 'learn-tutor' : null,
    useAccess: () => true,
    readText: () => 'chain rule',
    clearSelection() {},
    dismiss() {},
    inputActions: { captureInsertion: () => ({}), insertText: () => true },
    t: zh,
  })
  selectionEl.type(selectionEl.props).props.onClick()
  assert.deepEqual(notifications.at(-1), { text: '已填入草稿，尚未发送', ok: true })
  const documentSlot = slots.get('sidebar.right.tab.document.actions')
  const documentEl = documentSlot({
    absolutePath: '/workspace/notes/calc.md',
    useSession: selector => selector({ sessionId: 'tutor-live', subagent: null, removed: false }),
    useProjection: key => key === 'agentPreset' ? 'learn-tutor' : null,
    useAccess: () => true,
    inputActions: { captureInsertion: () => ({}), insertText: () => false },
    t: zh,
  })
  documentEl.type(documentEl.props).props.onClick()
  assert.deepEqual(notifications.at(-1), { text: '无法填入输入框', ok: false })

  assert.equal(isTutorSessionId(ctx, 'tutor-live'), true)
  assert.equal(isTutorSessionId(ctx, 'tutor-list'), true)
  assert.equal(isTutorSessionId(ctx, 'std-live'), false)
  assert.equal(isTutorSessionId(ctx, 'removed-list'), false)
  // Safe fallback when sessions service is missing or throws
  assert.equal(isTutorSessionId({}, 'tutor-live'), false)
  assert.equal(isTutorSessionId({ get() { throw new Error('boom') } }, 'tutor-live'), false)
  assert.equal(isTutorSessionId({ sessions }, 'tutor-live'), true)

  while (disposers.length) disposers.pop()()
  assert.equal(execListeners.size, 0, 'command/executed listener must dispose cleanly')
})

test('SelectionProbeAction calls useAccess unconditionally across null/tutor transitions and inserts probe without auto-sending', () => {
  const inserted = []
  const notifications = []
  let cleared = 0
  let dismissed = 0
  let submitted = 0
  const trace = []
  const makeProps = ({ session = { sessionId: 'tutor-1', subagent: null, removed: false }, preset = 'learn-tutor', canSend = true, insertOk = true } = {}) => ({
    ctx: { get: key => (key === 'contextMenus' ? { notify: (text, ok) => notifications.push({ text, ok }) } : undefined) },
    useSession: selector => { trace.push('useSession'); return selector(session) },
    useProjection: key => { trace.push('useProjection'); return key === 'agentPreset' ? preset : null },
    useAccess: perm => { trace.push(`useAccess:${perm}`); return canSend },
    readText: () => '  gradient\n  descent  ',
    clearSelection: () => { cleared++ },
    dismiss: () => { dismissed++ },
    inputActions: {
      captureInsertion: () => ({ start: 0, end: 0, draftRev: 3 }),
      insertText: (text, span) => { inserted.push({ text, span }); return insertOk },
      submit: () => { submitted++ },
    },
  })

  // Transition: null (standard) -> learn-tutor -> null (subagent) must invoke hooks in identical order every render
  for (const variant of [
    { preset: 'standard', expectVisible: false },
    { preset: 'learn-tutor', expectVisible: true },
    { session: { sessionId: 'x', subagent: {} }, preset: 'learn-tutor', expectVisible: false },
  ]) {
    trace.length = 0
    const html = render(SelectionProbeAction, makeProps(variant))
    assert.deepEqual(trace, ['useSession', 'useProjection', 'useAccess:session/prompt'])
    if (variant.expectVisible) assert.match(html, /划词深究/)
    else assert.equal(html, '')
  }

  assert.match(render(SelectionProbeAction, { ...makeProps(), t: en }), /Probe/)

  const el = SelectionProbeAction({ ...makeProps(), t: en })
  let prevented = false
  el.props.onPointerDown({ preventDefault() { prevented = true } })
  assert.equal(prevented, true, 'onPointerDown must call preventDefault to preserve DOM selection')

  el.props.onClick()
  assert.equal(inserted.length, 1)
  assert.ok(inserted[0].text.endsWith('\n\n  gradient\n  descent  '))
  assert.deepEqual(inserted[0].span, { start: 0, end: 0, draftRev: 3 })
  assert.equal(submitted, 0, 'Selection probe must not auto-submit')
  assert.equal(cleared, 1)
  assert.equal(dismissed, 1)
  assert.deepEqual(notifications, [{ text: en('prompt.inserted'), ok: true }])

  // Failed insertion emits failure toast and still dismisses selection pill without clearing selection
  const failEl = SelectionProbeAction({ ...makeProps({ insertOk: false }), t: en })
  failEl.props.onClick()
  assert.equal(cleared, 1, 'must not clear selection when insertion fails')
  assert.equal(dismissed, 2, 'must still dismiss selection pill on insertion failure')
  assert.deepEqual(notifications.at(-1), { text: en('prompt.insertFailed'), ok: false })

  const markdown = '```python\n' + 'if x:\n    return x\n'.repeat(30) + '```\n\n$$\n\\frac{a}{b}\n$$'
  SelectionProbeAction({ ...makeProps(), readText: () => markdown, t: zh }).props.onClick()
  assert.ok(inserted.at(-1).text.endsWith('\n\n' + markdown))
  const long = SelectionProbeAction({ ...makeProps(), readText: () => markdown.repeat(7), t: en })
  long.props.onClick()
  assert.deepEqual(notifications.at(-1), { text: en('selection.tooLong', { limit: 4000 }), ok: false })
  assert.equal(inserted.length, 3, 'must not insert truncated Markdown')
  assert.equal(cleared, 2, 'must preserve an oversized selection')
  SelectionProbeAction({ ...makeProps(), readText: () => ' \n\t ', t: en }).props.onClick()
  assert.equal(inserted.length, 3)
  const limit = '🧠'.repeat(4000)
  SelectionProbeAction({ ...makeProps(), readText: () => limit, t: en }).props.onClick()
  assert.ok(inserted.at(-1).text.endsWith(limit))
  assert.equal(insertIntoComposer({
    captureInsertion: () => ({ start: 3, end: 8, draftRev: 9 }),
    insertText: (_, span) => assert.deepEqual(span, { start: 8, end: 8, draftRev: 9 }) ?? true,
  }, 'hi'), true)
  assert.equal(insertIntoComposer({ captureInsertion: () => ({}), insertText: () => false, setDraft: () => { throw new Error('must not fallback when locked') } }, 'hi'), false)
})

test('DocumentStudyAction calls useAccess unconditionally across null/tutor/empty-path transitions and inserts absolutePath prompt without auto-sending', () => {
  const inserted = []
  const notifications = []
  let submitted = 0
  const trace = []
  const makeProps = ({ absolutePath = '/workspace/notes/linear-algebra.pdf', hostId, preset = 'learn-tutor', canSend = true, insertOk = true } = {}) => ({
    ctx: { get: key => (key === 'contextMenus' ? { notify: (text, ok) => notifications.push({ text, ok }) } : undefined) },
    absolutePath,
    hostId,
    useSession: selector => { trace.push('useSession'); return selector({ sessionId: 'tutor-1', subagent: null, removed: false }) },
    useProjection: key => { trace.push('useProjection'); return key === 'agentPreset' ? preset : null },
    useAccess: perm => { trace.push(`useAccess:${perm}`); return canSend },
    inputActions: {
      captureInsertion: () => ({ start: 0, end: 0, draftRev: 9 }),
      insertText: (text, span) => { inserted.push({ text, span }); return insertOk },
      submit: () => { submitted++ },
    },
  })

  // Transition: non-tutor -> empty path -> active tutor must invoke hooks in identical order every render
  for (const variant of [
    { preset: 'standard', expectVisible: false },
    { absolutePath: '', preset: 'learn-tutor', expectVisible: false },
    { hostId: 'ssh:lab', expectVisible: false },
    { preset: 'learn-tutor', expectVisible: true },
  ]) {
    trace.length = 0
    const html = render(DocumentStudyAction, makeProps(variant))
    assert.deepEqual(trace, ['useSession', 'useProjection', 'useAccess:session/prompt'])
    if (variant.expectVisible) assert.match(html, /导师精读/)
    else assert.equal(html, '')
  }

  assert.match(render(DocumentStudyAction, { ...makeProps(), t: en }), /Study/)

  const el = DocumentStudyAction({ ...makeProps(), t: zh })
  el.props.onClick()
  assert.equal(inserted.length, 1)
  assert.ok(inserted[0].text.includes('/workspace/notes/linear-algebra.pdf'))
  assert.equal(submitted, 0)
  assert.deepEqual(notifications, [{ text: zh('prompt.inserted'), ok: true }])

  const failEl = DocumentStudyAction({ ...makeProps({ insertOk: false }), t: en })
  failEl.props.onClick()
  assert.deepEqual(notifications.at(-1), { text: en('prompt.insertFailed'), ok: false })
})

test('handoff resolveServiceUrl resolves Notes and Todos endpoints against document.baseURI with safe fallback', () => {
  const origDocument = globalThis.document
  try {
    delete globalThis.document
    assert.equal(resolveServiceUrl('notes', 'identity'), '/api/corilo-notes/identity')
    assert.equal(resolveServiceUrl('notes', 'workspace/fs'), '/api/corilo-notes/workspace/fs')
    assert.equal(resolveServiceUrl('todos', 'identity'), '/api/corilo-todos/v2/identity')
    assert.equal(resolveServiceUrl('todos', 'tasks/create'), '/api/corilo-todos/v2/tasks/create')

    globalThis.document = { baseURI: 'https://corilo.example/dsh/' }
    assert.equal(resolveServiceUrl('notes', 'identity'), 'https://corilo.example/dsh/api/corilo-notes/identity')
    assert.equal(resolveServiceUrl('notes', 'workspace/fs'), 'https://corilo.example/dsh/api/corilo-notes/workspace/fs')
    assert.equal(resolveServiceUrl('todos', 'identity'), 'https://corilo.example/dsh/api/corilo-todos/v2/identity')
    assert.equal(resolveServiceUrl('todos', 'tasks/create'), 'https://corilo.example/dsh/api/corilo-todos/v2/tasks/create')

    globalThis.document = { baseURI: 'not-a-valid-url' }
    assert.equal(resolveServiceUrl('notes', 'identity'), '/api/corilo-notes/identity')
  } finally {
    if (origDocument === undefined) delete globalThis.document
    else globalThis.document = origDocument
  }
})

test('a renamed goal, topic or step preserves the original task and only offers it in its own library', () => {
  const origin = { kpId: 'join', destinationId: 'one', topic: 'Join', goal: 'SQL', step: 'Compare two tables' }
  const draft = { origin, title: 'Custom title', body: 'SQL · Join', day: '2031-02-01', requestId: 'stable' }
  const handoffs = new Map([[JSON.stringify(['todos', 'one', 'join']), { draft }]])
  const destination = { kind: 'todos', id: 'one', editor: { snapshot: () => ({ handoffs }) } }
  const props = { ...origin, destination, t: en }
  assert.doesNotMatch(render(PlanStep, props), /original step/)
  for (const field of ['goal', 'topic', 'step']) {
    const markup = render(PlanStep, { ...props, [field]: 'Unrelated step' })
    assert.match(markup, /Custom title/)
    assert.match(markup, /2031-02-01/)
    assert.match(markup, /Create task for original step/)
    assert.doesNotMatch(markup, /Unrelated step/)
  }
  assert.equal(render(OtherPlanDrafts, { destination, activeId: 'join' }), '')
  assert.match(render(OtherPlanDrafts, { destination, activeId: 'different' }), /Custom title/)
  assert.match(render(OtherPlanDrafts, { destination }), /Custom title/)
  assert.equal(render(OtherPlanDrafts, { destination: { ...destination, id: 'two' } }), '')
  assert.deepEqual(buildPlanTaskBody(draft), {
    requestId: 'stable', value: { title: 'Custom title', body: 'SQL · Join', startAt: '2031-02-01', allDay: true },
  })
})

test('a pending copy for a removed concept has a backup and discard path without disclosing the text', () => {
  const draft = { workspaceId: 'notes', kpId: 'old', name: 'custom.md', markdown: 'Private preview' }
  const handoffs = new Map([['key', { draft, dirty: true }]])
  const destination = { id: 'notes', editor: { snapshot: () => ({ handoffs }) } }
  const course = { chapters: [] }
  const markup = render(DetachedCopies, { destination, course, t: en })
  assert.match(markup, /custom.md/)
  assert.match(markup, /Discard draft/)
  assert.doesNotMatch(markup, /Private preview|createNote/)
  assert.equal(render(DetachedCopies, { destination: { ...destination, id: 'another' }, course }), '')
  course.chapters.push({ kps: [{ id: 'old' }] })
  assert.equal(render(DetachedCopies, { destination, course }), '')
})

test('single note preview checks the complete export and retains the edited filename', () => {
  assert.equal(noteName('Rows / guests', 'Study'), 'Study · Rows guests.md')
  assert.equal(noteName('a'.repeat(80), 'Study'), 'Study · ' + 'a'.repeat(50) + '.md')
  const draft = { revision: 'v1', name: 'Custom.md', markdown: '# Rows\nSource A' }
  const copy = { scope: 'notebook', revision: 'v1', markdown: draft.markdown }
  assert.equal(checkCopy(draft, copy), undefined)
  assert.equal(checkCopy(draft, { ...copy, revision: 'v2' }).reason, 'stale')
  assert.equal(checkCopy(draft, { ...copy, scope: 'course' }).reason, 'stale')
  const markdown = '# Rows\nSource B'
  assert.deepEqual(checkCopy(draft, { ...copy, markdown }), {
    reason: 'previewChanged', draft: { ...draft, markdown },
  })
})

test('handoff requires Planner v3 with keyed creation and a Files.md workspace with named copies', () => {
  const planner = { format: 3, id: 'tasks', requestId: true }
  const notes = { interface: 'filesmd', workspaceId: 'notes', namedCopy: true }
  assert.equal(destinationId('todos', planner), 'tasks')
  assert.equal(destinationId('notes', notes), 'notes')
  for (const requestId of [false, undefined, 'true']) {
    assert.equal(destinationId('todos', { ...planner, requestId }), null)
  }
  assert.equal(destinationId('todos', { ...planner, format: 2 }), null)
  assert.equal(destinationId('notes', { ...notes, namedCopy: false }), null)
  assert.equal(destinationId('notes', { ...notes, interface: 'classic' }), null)
})

test('PlanStep reuses the draft request ID until edited and handoff fires cross-page toast + notes deep-link', async () => {
  const draft = { title: '  Practice joins  ', body: 'Study · SQL', day: '2026-12-17', requestId: 'req-2' }
  assert.equal(editPlanDraft(draft, { day: draft.day }), draft)
  const changed = editPlanDraft(draft, { day: '' })
  assert.notEqual(changed.requestId, draft.requestId)
  assert.equal(changed.day, '')
  const payload = buildPlanTaskBody(draft)
  assert.deepEqual(payload, {
    value: { title: 'Practice joins', body: 'Study · SQL', startAt: '2026-12-17', allDay: true },
    requestId: 'req-2',
  })
  assert.deepEqual(buildPlanTaskBody(draft), payload)
  assert.equal(buildPlanTaskBody(changed).requestId, changed.requestId)
  assert.ok(createRequestId().length >= 8)

  // Verify PlanStep & CopyNote static renders
  const dummyDest = { id: 'dest-1', kind: 'todos', editor: createDraftRegistry().forSession('s') }
  assert.match(render(PlanStep, { destination: dummyDest, goal: 'SQL', topic: 'Joins', step: 'Try left join' }), /data-action="to-todos"/)
  assert.match(render(CopyNote, { destination: { ...dummyDest, kind: 'notes' }, sessionId: 's', kpId: 'a', revision: 'r' }), /data-action="to-notes"/)

  // Verify native actions use shared scoped tokens alongside DSH typography.
  const css = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8')
  const nativeCss = css.slice(css.indexOf('.la-selection-action'))
  assert.match(nativeCss, /--ui-accent/)
  assert.match(nativeCss, /--dsw-font-xs-13/)
  assert.match(nativeCss, /--dsw-alias-border-l4/)
  assert.match(nativeCss, /--dsw-alias-brand-primary/)
  assert.match(nativeCss, /height:\s*var\(--ui-h-md\)/)
  assert.match(nativeCss, /min-height:\s*44px/)

  // Verify cross-page toast & CopyNote corilo-notes:open deep-link ordering
  const order = []
  const origWindow = globalThis.window
  const target = new EventTarget()
  target.addEventListener('corilo-notes:open', event => order.push({ event: 'corilo-notes:open', path: event.detail.path }))
  globalThis.window = target
  try {
    const notifications = []
    const notesDest = {
      id: 'ws-1', kind: 'notes',
      open: () => order.push({ event: 'selectPanel', panel: 'corilo-notes' }),
      notify: (text, action) => notifications.push({ text, action }),
      create: async body => {
        assert.equal(body.method, 'namedCopy')
        return { path: '学习 · 聚合.md' }
      },
    }
    await assert.rejects(commitHandoff({ ...notesDest, create: async () => ({ id: 'no-path' }) }, {}, 'Saved', en))
    assert.equal(notifications.length, 0)
    const committed = await commitHandoff(notesDest, { method: 'namedCopy', name: '学习 · 聚合.md', text: '# Hi' }, 'Saved', en)
    assert.equal(committed, '学习 · 聚合.md')
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0].text, 'Saved')
    assert.equal(notifications[0].action.label, 'Open Notes')
    assert.equal(notifications[0].action.failureLabel, 'Could not open Notes')

    // Triggering toast Open action must dispatch corilo-notes:open BEFORE calling destination.open()
    notifications[0].action.run()
    assert.deepEqual(order, [
      { event: 'corilo-notes:open', path: '学习 · 聚合.md' },
      { event: 'selectPanel', panel: 'corilo-notes' },
    ])

    // Todos handoff calls notify and opens todos panel without dispatching corilo-notes:open
    order.length = 0
    notifications.length = 0
    const createdPayloads = []
    const todosDest = {
      id: 'todos-1', kind: 'todos',
      open: () => order.push({ event: 'selectPanel', panel: 'corilo-todos' }),
      notify: (text, action) => notifications.push({ text, action }),
      create: async body => { createdPayloads.push(body); return { id: 'task-1' } },
    }
    await commitHandoff(todosDest, payload, 'Scheduled', en)
    assert.equal(createdPayloads[0].requestId, 'req-2')
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0].action.label, 'Open Todos')
    notifications[0].action.run()
    assert.deepEqual(order, [{ event: 'selectPanel', panel: 'corilo-todos' }])

    // Direct openDestination check
    order.length = 0
    openDestination(notesDest, 'extra.md')
    assert.deepEqual(order, [
      { event: 'corilo-notes:open', path: 'extra.md' },
      { event: 'selectPanel', panel: 'corilo-notes' },
    ])
  } finally {
    if (origWindow === undefined) delete globalThis.window
    else globalThis.window = origWindow
  }
})

test('real Cordis Context mounts learn-anything /review command dynamically and disposes cleanly', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'learn-cordis-cmd-'))
  const root = new Context()
  t.after(async () => {
    await root.fiber.dispose()
    await rm(cwd, { recursive: true, force: true })
  })
  const registeredTools = new Map()
  const registeredCommands = new Map()
  root.provide('tools', {
    register: tool => { registeredTools.set(tool.name, tool); return () => registeredTools.delete(tool.name) },
    guard: () => () => {},
  })
  root.provide('systemPrompt', { section: () => () => {} })
  root.provide('sessionProjections', { register: async () => () => {} })
  root.provide('commands', {
    register: def => { registeredCommands.set(def.name, def); return () => registeredCommands.delete(def.name) },
  })
  root.logger = Object.assign(() => ({ warn() {}, error() {} }), { warn() {}, error() {} })
  const fiber = await root.plugin(learnHost, {})
  assert.ok(registeredCommands.has('review'), 'Cordis should inject commands and register /review')
  assert.ok(registeredTools.has('learn_map'))

  const session = { id: 'cordis-1', header: { cwd, agentPreset: 'learn-tutor' }, seq: 0, eventAt: () => null }
  await registeredTools.get('learn_map').execute({
    action: 'save', goal: 'Cordis test', domain: 'conceptual',
    chapters: [{ title: 'C1', kps: [{ id: 'k1', title: 'Topic 1' }] }],
  }, { agent: { session }, callId: 'c1', signal: new AbortController().signal })
  const res = await registeredCommands.get('review').handler({
    agent: { session }, rawInput: '', signal: new AbortController().signal,
  })
  assert.equal(res.kind, 'success')
  assert.match(res.text, /All caught up/)

  await fiber.dispose()
  assert.equal(registeredCommands.has('review'), false, 'Cordis dispose must unregister /review')
})
