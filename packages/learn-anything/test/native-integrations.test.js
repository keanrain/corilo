import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Context } from '@deepseek-ai/cordis'
import * as learnHost from '../src/host/index.js'
import { apply, Config, executeReviewCommand } from '../src/host/index.js'
import { paths, writeJson } from '../src/host/store.js'

const require = createRequire(import.meta.url)
const jsx = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context)
    const source = transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'jsx' }).code
    return { format: 'module', shortCircuit: true, source }
  },
})
const {
  DocumentStudyAction, SelectionProbeAction, formatSelectionExcerpt, insertIntoComposer, isTutorSessionId,
} = await import('../src/client/native-integrations.jsx')
const {
  CopyNote, PlanStep, buildPlanTaskBody, commitHandoff, createRequestId, createRequestIdTracker, openDestination,
} = await import('../src/client/handoff.jsx')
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
  assert.ok(dueResult.text.indexOf('[kp2]') < dueResult.text.indexOf('[kp4]'))
  assert.ok(dueResult.text.indexOf('[kp4]') < dueResult.text.indexOf('[kp3]'))
  assert.ok(!dueResult.text.includes('[kp1]'), '6th due item should be truncated behind top 5')
  assert.ok(!dueResult.text.includes(cwd))
})

test('client bundle wires /review decoration, selection action, and document study action strictly for learn-tutor', () => {
  const bundle = readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8')
  let mod
  const slots = new Map()
  const decorations = new Map()
  const openedTabs = []
  const documentStub = { head: { append() {} }, createElement: () => ({ dataset: {} }) }
  const windowStub = new EventTarget()
  windowStub.__ModuleLoader__ = { load: ({ factory }) => { mod = factory(require) } }
  runInNewContext(bundle, { window: windowStub, document: documentStub })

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
        byId: { 'tutor-list': { id: 'tutor-list' }, 'sub-list': { id: 'sub-list', origin: 'subagent' } },
        projectionsBySession: {
          'tutor-list': { values: { agentPreset: 'learn-tutor' } },
          'sub-list': { values: { agentPreset: 'learn-tutor' } },
        },
      }),
    },
  }

  const ctx = {
    effect: fn => fn(),
    get: key => ({ sessions, sidebarRight: { openTab: (kind, opts) => openedTabs.push({ kind, opts }) } }[key]),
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

  const reviewDec = decorations.get('review')
  assert.ok(reviewDec, 'commandUi.decorate must register review')
  assert.equal(reviewDec.available({ sessionId: 'tutor-live' }), true)
  assert.equal(reviewDec.available({ sessionId: 'tutor-list' }), true)
  assert.equal(reviewDec.available({ sessionId: 'std-live' }), false)
  assert.equal(reviewDec.available({ sessionId: 'tutor-sub' }), false)
  assert.equal(reviewDec.available({ sessionId: 'sub-list' }), false)
  assert.equal(reviewDec.available({ sessionId: 'unknown' }), false)

  reviewDec.ui.run({ sessionId: 'std-live' })
  assert.equal(openedTabs.length, 0)
  reviewDec.ui.run({ sessionId: 'tutor-live' })
  assert.equal(openedTabs.length, 1)
  assert.equal(openedTabs[0].kind, 'corilo-learn')
  assert.equal(openedTabs[0].opts.params.view, 'map')

  assert.ok(slots.has('conversation.chat.selection-actions'))
  assert.ok(slots.has('sidebar.right.tab.document.actions'))
  assert.equal(isTutorSessionId(ctx, 'tutor-live'), true)
  assert.equal(isTutorSessionId(ctx, 'std-live'), false)
})

test('SelectionProbeAction renders only in learn-tutor, preserves selection on pointerdown, and inserts probe without auto-sending', () => {
  const inserted = []
  let cleared = 0
  let dismissed = 0
  let submitted = 0
  const baseProps = {
    useSession: selector => selector({ sessionId: 'tutor-1', subagent: null, removed: false }),
    useProjection: key => key === 'agentPreset' ? 'learn-tutor' : null,
    useAccess: () => true,
    readText: () => '  gradient\n  descent  ',
    clearSelection: () => { cleared++ },
    dismiss: () => { dismissed++ },
    inputActions: {
      captureInsertion: () => ({ start: 0, end: 0, draftRev: 3 }),
      insertText: (text, span) => { inserted.push({ text, span }); return true },
      submit: () => { submitted++ },
    },
  }

  // Hidden outside learn-tutor or in subagent
  assert.equal(render(SelectionProbeAction, { ...baseProps, useProjection: () => 'standard' }), '')
  assert.equal(render(SelectionProbeAction, { ...baseProps, useSession: s => s({ sessionId: 'x', subagent: {} }) }), '')

  // Visible in learn-tutor
  assert.match(render(SelectionProbeAction, baseProps), /划词深究/)
  assert.match(render(SelectionProbeAction, { ...baseProps, t: en }), /Probe/)

  const el = SelectionProbeAction({ ...baseProps, t: en })
  let prevented = false
  el.props.onPointerDown({ preventDefault() { prevented = true } })
  assert.equal(prevented, true, 'onPointerDown must call preventDefault to preserve DOM selection')

  el.props.onClick()
  assert.equal(inserted.length, 1)
  assert.match(inserted[0].text, /gradient descent/)
  assert.deepEqual(inserted[0].span, { start: 0, end: 0, draftRev: 3 })
  assert.equal(submitted, 0, 'Selection probe must not auto-submit')
  assert.equal(cleared, 1)
  assert.equal(dismissed, 1)
  assert.equal(formatSelectionExcerpt('a'.repeat(500)).length, 401)
  assert.equal(insertIntoComposer({ captureInsertion: () => ({}), insertText: () => false, setDraft: () => { throw new Error('must not fallback when locked') } }, 'hi'), false)
})

test('DocumentStudyAction renders only in learn-tutor and inserts absolutePath prompt without auto-sending', () => {
  const inserted = []
  let submitted = 0
  const baseProps = {
    absolutePath: '/workspace/notes/linear-algebra.pdf',
    useSession: selector => selector({ sessionId: 'tutor-1', subagent: null, removed: false }),
    useProjection: key => key === 'agentPreset' ? 'learn-tutor' : null,
    useAccess: () => true,
    inputActions: {
      captureInsertion: () => ({ start: 0, end: 0, draftRev: 9 }),
      insertText: (text, span) => { inserted.push({ text, span }); return true },
      submit: () => { submitted++ },
    },
  }

  assert.equal(render(DocumentStudyAction, { ...baseProps, useProjection: () => 'standard' }), '')
  assert.equal(render(DocumentStudyAction, { ...baseProps, absolutePath: '' }), '')
  assert.match(render(DocumentStudyAction, baseProps), /导师精读/)
  assert.match(render(DocumentStudyAction, { ...baseProps, t: en }), /Study/)

  const el = DocumentStudyAction({ ...baseProps, t: zh })
  el.props.onClick()
  assert.equal(inserted.length, 1)
  assert.ok(inserted[0].text.includes(baseProps.absolutePath))
  assert.equal(submitted, 0)
})

test('PlanStep requestId stays stable across retries, regenerates only after confirmed edit, and handoff fires cross-page toast + notes deep-link', async () => {
  let seq = 0
  const tracker = createRequestIdTracker(() => `req-${++seq}`)
  const firstId = tracker.reset()
  assert.equal(firstId, 'req-1')
  // Retrying the same submission or editing before a confirmed save preserves requestId
  assert.equal(tracker.current(), 'req-1')
  assert.equal(tracker.onEdit(), 'req-1')
  const payload = buildPlanTaskBody({ title: '  Practice joins  ', body: 'Study · SQL', day: '2026-12-17' }, tracker.current())
  assert.deepEqual(payload, {
    value: { title: 'Practice joins', body: 'Study · SQL', startAt: '2026-12-17', allDay: true },
    requestId: 'req-1',
  })
  // After confirmed save, an edit regenerates requestId
  tracker.markConfirmed()
  assert.equal(tracker.onEdit(), 'req-2')
  assert.equal(tracker.current(), 'req-2')
  assert.ok(createRequestId().length >= 8)

  // Verify PlanStep & CopyNote static renders
  const dummyDest = { id: 'dest-1', kind: 'todos', open() {}, create: async () => ({ id: 't1' }) }
  assert.match(render(PlanStep, { destination: dummyDest, goal: 'SQL', topic: 'Joins', step: 'Try left join' }), /data-action="to-todos"/)
  assert.match(render(CopyNote, { destination: { ...dummyDest, kind: 'notes' }, sessionId: 's', kpId: 'a', revision: 'r' }), /data-action="to-notes"/)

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
    const committed = await commitHandoff(notesDest, { method: 'namedCopy', name: '学习 · 聚合.md', text: '# Hi' }, 'Saved', en)
    assert.equal(committed.savedPath, '学习 · 聚合.md')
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
    assert.equal(createdPayloads[0].requestId, 'req-1')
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
