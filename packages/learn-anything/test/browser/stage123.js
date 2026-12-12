import * as React from 'react'
import * as jsx from 'react/jsx-runtime'
import * as ReactDOM from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Exercise } from '../../src/client/exercise.js'
import { QuizCard } from '../../src/client/quiz.js'

const h = React.createElement

const state = {
  prefs: {
    version: 1,
    decision: { enabled: false, endpoint: 'https://generativelanguage.googleapis.com/v1beta/decisions', model: 'gemini-decision-1', threshold: 0.85, timeoutMs: 2500, statementCheck: true, materialRerank: true, fastGrading: true },
    ui: { compactQuiz: false },
  },
  target: {
    view: {
      view: 'target-map',
      kp: { id: 'pool', title: '线程池任务调度', kind: 'knowledge', phase: 'verify', mastery: 'novice' },
      sources: ['m-doc#1'],
      models: [{
        id: 'm1',
        type: 'associative',
        phase: 'verify',
        mastery: 'novice',
        input: '核心线程已满且队列未满',
        output: '新任务进入队列排队',
        statement: '旧版：核心线程忙就扩容。',
        retrySummary: { retryOf: 'v-original', question: '队列未满时呢？', answer: '直接扩容', status: 'pending',
          latest: { question: '三个空位时呢？', answer: '先入队等待' } },
        history: [{ text: '初版：任务直接进线程执行。', at: '2026-12-01T08:00:00.000Z' }],
        annotation: '',
        examples: [],
        verifications: [],
      }],
    },
    revision: 'rev-1',
  },
  outline: {
    view: {
      view: 'outline',
      goal: '并发编程实战',
      status: 'active',
      chapters: [{
        id: 'ch1',
        title: '线程池',
        kps: [
          { id: 'pool', title: '线程池任务调度', kind: 'knowledge', phase: 'verify', mastery: 'novice', freshness: 'due', estMinutes: 15, prerequisites: [] },
          { id: 'queue', title: '阻塞队列选型', kind: 'knowledge', phase: 'mastered', mastery: 'proficient', freshness: 'fresh', estMinutes: 10, prerequisites: ['pool'] },
        ],
      }],
      resources: [],
    },
    revision: 'out-1',
  },
}

window.fetch = async (url, init = {}) => {
  const body = init.body ? JSON.parse(init.body) : {}
  if (url.endsWith('/settings/read')) {
    return Response.json({ ok: true, value: { preferences: state.prefs, decisionStatus: { serviceAvailable: true, active: state.prefs.decision.enabled } } })
  }
  if (url.endsWith('/settings/save')) {
    state.prefs = {
      version: 1,
      decision: { ...state.prefs.decision, ...(body.preferences?.decision ?? {}) },
      ui: { ...state.prefs.ui, ...(body.preferences?.ui ?? {}) },
    }
    return Response.json({ ok: true, value: { preferences: state.prefs, decisionStatus: { serviceAvailable: true, active: state.prefs.decision.enabled } } })
  }
  if (url.endsWith('/settings/test')) {
    return Response.json({ ok: true, value: { ok: true, model: 'gemini-decision-1', latencyMs: 120, probability: 0.99 } })
  }
  if (url.endsWith('/target/read')) {
    return Response.json({ ok: true, value: state.target })
  }
  if (url.endsWith('/target/check')) {
    return Response.json({
      ok: true,
      value: {
        mode: 'decision',
        latencyMs: 145,
        score: 3.9,
        checks: [
          { id: 'trigger', ok: true },
          { id: 'boundary', ok: true },
          { id: 'accurate', ok: true },
          { id: 'ownWords', ok: true },
        ],
        summaryKey: 'statement_ready',
      },
    })
  }
  if (url.endsWith('/target/save')) {
    const edited = body.models?.[0]?.statement ?? ''
    state.target = {
      revision: 'rev-2',
      view: {
        ...state.target.view,
        models: [{
          ...state.target.view.models[0],
          statement: edited,
          history: [...state.target.view.models[0].history, { text: state.target.view.models[0].statement, at: '2026-12-07T08:00:00.000Z' }],
        }],
      },
    }
    return Response.json({ ok: true, value: state.target })
  }
  if (url.endsWith('/target/export')) {
    const payload = { kpId: 'pool', title: '线程池任务调度', filename: 'pool.md', markdown: '# 线程池任务调度\n\n- 当前理解：' + state.target.view.models[0].statement }
    window.__lastExport = payload
    return Response.json({ ok: true, value: payload })
  }
  if (url.endsWith('/outline/read')) {
    return Response.json({ ok: true, value: state.outline })
  }
  return Response.json({ ok: false, error: { message: 'unknown route' } }, { status: 404 })
}

let plugin
window.__ModuleLoader__ = { load: ({ factory }) => { plugin = factory((name) => ({ react: React, 'react/jsx-runtime': jsx, 'react-dom': ReactDOM })[name]) } }
await import('../../src/client/index.js')

const original = {
  options: { key: 'assistant-step' },
  component: ({ node }) => h('div', null, (node?.data?.blocks ?? []).filter((b) => b.kind === 'text').map((b) => b.text).join('\n')),
}
const slots = new Map()
const ctx = {
  locale: { getSnapshot: () => ({ active: 'zh' }), register: () => () => {}, subscribe: () => () => {} },
  inject(names, fn) { if (names.includes('sidebarRight') || names.includes('locale')) fn(ctx) },
  effect: (fn) => fn(),
  sidebarRightTabs: { register() {} },
  uiConversation: { events: { register() {} } },
  slots: { entries: () => [original], inject: (_, fn) => fn(), register: ({ name, key = '' }, component) => slots.set(`${name}:${key}`, component) },
}
plugin.apply(ctx)

const turn = { end: { seq: 5 }, data: new Map([['learn-anything', { views: [{ seq: 2, callId: 'c-tm', view: state.target.view }] }]]) }
const snapshot = { views: new Map([['chat', { timeline: { turns: new Map([[1, turn]]) }, legacy: { nodes: [] } }]]) }
const listeners = new Set()
let rev = 0
const sentPrompts = []
let composerDraft = '暂存测试草稿'
let practiceAnswers = {}
const useSession = (sel) => sel({ sessionId: 's-stage' })

const publish = () => { rev++; listeners.forEach((fn) => fn()) }
const useInput = (select) => {
  React.useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn) }, () => rev)
  return select({ phase: 'plain', draft: composerDraft, attachmentIds: [], queue: [] })
}
const useConversation = (select) => {
  React.useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn) }, () => rev)
  return select(snapshot)
}
const inputActions = {
  setDraft(text) { composerDraft = text; publish() },
  submit() {
    sentPrompts.push(composerDraft)
    snapshot.views.get('chat').legacy.nodes.push({ kind: 'user', seq: 5 + sentPrompts.length, content: [{ type: 'text', text: composerDraft }] })
    composerDraft = ''
    publish()
  },
}

const practiceView = {
  view: 'quiz',
  id: 'q-practice-stage',
  purpose: 'practice',
  ui: 'root = Quiz("热身试试", "predict", [Scene("核心线程都在忙，队列未满。"), Choice("任务去向？", ["排队", "扩容"]), Reason("说说直觉？")], 3)',
}
const stashView = {
  view: 'quiz',
  id: 'q-stash-stage',
  ui: 'root = Quiz("正式验证", "scenario", [Reason("写下你的判断")], 2)',
}

const focus = location.search === '?focus'
if (focus) {
  composerDraft = ''
  turn.data.get('learn-anything').views.push({ seq: 3, callId: 'q', view: {
    view: 'quiz', id: 'focus', question: '新请求先去哪里？',
    ui: 'root = Quiz("新请求先去哪里？", "predict", [Scene("咖啡店的两位店员都在做咖啡，等候区还有一个空位。只有等候区满了，才会请人帮忙。"), Choice("这时来了一位顾客，应该怎么做？", ["先排队等候", "请人帮忙"]), Reason("说说你的理由")], 3)',
  } })
}

function StageHarness() {
  React.useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn) }, () => rev)
  const Learning = slots.get('sidebar.right.pane.tab:@corilo/learn-anything/learning')
  if (focus) return h('main', { style: { height: '100dvh' } }, h(Learning, {
    useSession, useInput, useConversation, inputActions,
    useTabInfo: () => ({ tab: { navigation: { revision: 1, params: {} } } }),
    useProjection: () => ({ goal: '理解线程池的调度规则', total: 4, mastered: 1, due: 1,
      current: { id: 'pool', phase: 'verify', title: '线程池任务调度' } }),
  }))
  return h('div', { style: { maxWidth: '820px', margin: '16px auto', display: 'grid', gap: '20px' } },
    h('section', { id: 'learning-panel' },
      h(Learning, {
        useSession,
        useTabInfo: () => ({ tab: { navigation: { revision: 1, params: {} } } }),
        useConversation,
        useProjection: () => null,
        useInput,
        inputActions,
      })),
    h('section', { id: 'practice-exercise' },
      h(Exercise, { view: practiceView, answers: practiceAnswers, onChange: (a) => { practiceAnswers = a; publish() }, status: { closed: null, canSend: true, blocked: '' }, onAction() {} })),
    h('section', { id: 'stash-exercise' },
      h(QuizCard, { view: stashView, useSession, useInput, useConversation, inputActions })),
    h('pre', { id: 'sent-prompts' }, JSON.stringify(sentPrompts)),
    h('pre', { id: 'composer-draft' }, composerDraft))
}

createRoot(document.getElementById('root')).render(h(StageHarness))
