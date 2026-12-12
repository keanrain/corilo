import * as react from 'react'
import { Icon } from './icons.js'
import { t, useUiLocale } from './locale.js'

const h = react.createElement

let uiPrefs = { compactQuiz: false }
const listeners = new Set()
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener) }
const snapshot = () => uiPrefs

export function getUiPrefs() {
  return uiPrefs
}

export function setUiPrefs(next) {
  const compactQuiz = Boolean(next?.compactQuiz)
  if (uiPrefs.compactQuiz === compactQuiz) return
  uiPrefs = { compactQuiz }
  listeners.forEach((listener) => listener())
}

export function useUiPrefs() {
  return react.useSyncExternalStore(subscribe, snapshot, snapshot)
}

export async function settingsRequest(action, sessionId, data = {}) {
  const response = await fetch(`/api/learn-anything/settings/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, ...data }),
  })
  let result = null
  try { result = await response.json() } catch {}
  if (!response.ok || !result?.ok) throw new Error(result?.error?.message ?? `HTTP ${response.status}`)
  return result.value
}

const DEFAULT_FORM = {
  decision: {
    enabled: false,
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/decisions',
    model: 'gemini-decision-1',
    threshold: 0.85,
    timeoutMs: 1200,
    statementCheck: true,
    materialRerank: true,
    fastGrading: true,
  },
  ui: { compactQuiz: false },
}
const EMPTY_STATUS = { serviceAvailable: false, active: false }

export function SettingsPanel({ sessionId, request = settingsRequest }) {
  useUiLocale()
  const live = react.useRef(false)
  react.useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const [form, setForm] = react.useState(DEFAULT_FORM)
  const [status, setStatus] = react.useState(EMPTY_STATUS)
  const [busy, setBusy] = react.useState(false)
  const [notice, setNotice] = react.useState('')
  const [error, setError] = react.useState('')
  const [override, setOverride] = react.useState(false)
  const global = !sessionId
  const act = (name) => request(global ? `global/${name}` : name, sessionId)
  const call = (name, data) => request(global ? `global/${name}` : name, sessionId, data)

  react.useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    act('read').then((value) => {
      if (cancelled || !live.current || !value?.preferences) return
      setForm(value.preferences)
      setStatus(value.decisionStatus ?? EMPTY_STATUS)
      setOverride(Boolean(value.override))
      if (!global) setUiPrefs(value.preferences.ui)
    }).catch((err) => {
      if (!cancelled && live.current) setError(err.message)
    }).finally(() => {
      if (!cancelled && live.current) setBusy(false)
    })
    return () => { cancelled = true }
  }, [sessionId])

  const patchDecision = (patch) => setForm((prev) => ({ ...prev, decision: { ...prev.decision, ...patch } }))
  const patchUi = (patch) => setForm((prev) => ({ ...prev, ui: { ...prev.ui, ...patch } }))

  const save = async () => {
    setBusy(true); setNotice(''); setError('')
    try {
      const value = await call('save', { preferences: form })
      if (!live.current) return
      setForm(value.preferences)
      setStatus(value.decisionStatus ?? status)
      setOverride(Boolean(value.override))
      if (!global) setUiPrefs(value.preferences.ui)
      setNotice(t('设置已保存'))
    } catch (err) {
      if (live.current) setError(err.message)
    } finally {
      if (live.current) setBusy(false)
    }
  }

  const reset = async () => {
    setBusy(true); setNotice(''); setError('')
    try {
      const value = await request('reset', sessionId)
      if (!live.current) return
      setForm(value.preferences); setOverride(false); setUiPrefs(value.preferences.ui)
      setNotice(t('已恢复为全局设置'))
    } catch (err) { if (live.current) setError(err.message) }
    finally { if (live.current) setBusy(false) }
  }

  const test = async () => {
    setBusy(true); setNotice(''); setError('')
    try {
      const result = await call('test', { decision: form.decision })
      if (live.current) setNotice(t('连接成功 · {ms} ms', { ms: result.latencyMs }))
    } catch (err) {
      if (live.current) setError(err.message)
    } finally {
      if (live.current) setBusy(false)
    }
  }

  const d = form.decision
  const gradingOnly = d.enabled && d.fastGrading && !d.statementCheck && !d.materialRerank
  const check = (checked, disabled, onChange, label) => h('label', { className: 'la-check' },
    t(label), h('input', { type: 'checkbox', checked, disabled, onChange: (e) => onChange(e.target.checked) }))
  return h('section', { className: 'la-card la-settings', 'aria-label': global ? 'Learn Agent' : t('学习设置') },
    h('h3', { className: 'la-title' }, global ? 'Learn Agent' : t('学习设置')),
    h('p', { className: 'la-sub' }, global ? t('所有学习工作区的默认设置。')
      : t(override ? '此学习工作区使用独立设置。' : '跟随全局设置，保存后仅对此学习工作区生效。')),
    h('div', { className: 'la-settings-group' },
      h('p', { className: 'la-eyebrow' }, t('决策模型加速（Gemini Decision 1）')),
      h('p', { className: 'la-settings-key', 'data-ready': status.serviceAvailable }, t(status.serviceAvailable ? 'DSH 决策服务可用' : 'DSH 决策服务不可用')),
      h('p', { className: 'la-sub' }, t(status.serviceAvailable
        ? '快速判题会把题面、作答、参考答案和相关学习记录交给 DSH 决策服务。存疑时转交考官。'
        : '当前使用独立考官。连接 DSH 共享服务后可加速判题。')),
      status.serviceAvailable || d.enabled ? h('div', { className: 'la-inline-cta' },
        check(d.enabled, busy, (v) => patchDecision({ enabled: v }), '启用决策模型加速'),
        status.serviceAvailable ? h('button', { type: 'button', className: 'la-btn', disabled: busy || gradingOnly,
          'aria-pressed': gradingOnly, onClick: () => patchDecision({ enabled: true, fastGrading: true, statementCheck: false, materialRerank: false }) },
          gradingOnly ? h(Icon, { name: 'check' }) : null, t('仅加速判题')) : null) : null,
      d.enabled ? h('details', { className: 'la-settings-adv' },
        h('summary', null, t('加速范围与门槛'), h(Icon, { name: 'chevron', className: 'la-chevron' })),
        h('div', { className: 'la-settings-sub' },
          check(d.fastGrading, busy, (v) => patchDecision({ fastGrading: v }), '高置信快速判题'),
          check(d.statementCheck, busy, (v) => patchDecision({ statementCheck: v }), '检查我的理解'),
          check(d.materialRerank, busy, (v) => patchDecision({ materialRerank: v }), '教材检索智能重排'),
          h('label', { className: 'la-settings-field' },
            h('span', null, t('高置信门槛 · {value}%', { value: Math.round(d.threshold * 100) })),
            h('input', { type: 'range', min: 0.65, max: 0.98, step: 0.01, value: d.threshold, disabled: busy || !d.fastGrading, onChange: (e) => patchDecision({ threshold: Number(e.target.value) }) })))) : null),
    h('div', { className: 'la-settings-group' },
      h('p', { className: 'la-eyebrow' }, t('练习界面')),
      check(form.ui.compactQuiz, busy, (v) => patchUi({ compactQuiz: v }), '隐藏练习卡的把握度选项')),
    h('div', { className: 'la-settings-actions' },
      h('button', { type: 'button', className: 'la-action', disabled: busy, onClick: save }, t('保存设置')),
      status.serviceAvailable && d.enabled ? h('button', { type: 'button', className: 'la-btn', disabled: busy, onClick: test }, t('测试连接')) : null,
      !global && override ? h('button', { type: 'button', className: 'la-btn', disabled: busy, onClick: reset }, t('恢复为全局设置')) : null),
    notice ? h('p', { className: 'la-sub', role: 'status' }, notice) : null,
    error ? h('p', { role: 'alert', className: 'la-error' }, error) : null)
}
