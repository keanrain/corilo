import * as react from 'react'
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
    timeoutMs: 2500,
    statementCheck: true,
    materialRerank: true,
    fastGrading: true,
  },
  ui: { compactQuiz: false },
}
const EMPTY_STATUS = { keyConfigured: false, keySource: null, active: false }

export function SettingsPanel({ sessionId, request = settingsRequest }) {
  useUiLocale()
  const live = react.useRef(false)
  react.useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const [form, setForm] = react.useState(DEFAULT_FORM)
  const [apiKey, setApiKey] = react.useState('')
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

  const saveKey = async () => {
    setBusy(true); setError(''); setNotice('')
    try {
      const value = await call('key', { apiKey })
      if (!live.current) return
      setApiKey(''); setStatus(value.decisionStatus); setNotice(t('密钥已保存'))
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
  const check = (checked, disabled, onChange, label) => h('label', { className: 'la-check' },
    h('input', { type: 'checkbox', checked, disabled, onChange: (e) => onChange(e.target.checked) }), t(label))
  const field = (label, type, value, onChange) => h('label', { className: 'la-settings-field' },
    h('span', null, t(label)), h('input', { type, value, disabled: busy, onChange: (e) => onChange(e.target.value) }))
  return h('section', { className: 'la-card la-settings', 'aria-label': global ? 'Learn Agent' : t('学习设置') },
    h('h3', { className: 'la-title' }, global ? 'Learn Agent' : t('学习设置')),
    h('p', { className: 'la-sub' }, global ? t('全局设置，对所有学习对话生效。单个对话的覆盖请在学习面板的“设置”中配置。')
      : t(override ? '当前对话使用独立设置。全局设置请在侧边栏 Learn Agent 中配置。' : '当前跟随全局设置；保存后仅对当前对话生效。全局设置请在侧边栏 Learn Agent 中配置。')),
    h('div', { className: 'la-settings-group' },
      h('p', { className: 'la-eyebrow' }, t('决策模型加速（Gemini Decision 1）')),
      h('p', { className: 'la-settings-key', 'data-ready': status.keyConfigured }, t(status.keyConfigured ? '已配置 API Key' : '未配置 API Key')),
      h('p', { className: 'la-sub' }, t('密钥由 DSH 保存，同一安装中的导师会话共用。')),
      ...(global ? [
        h('label', { key: 'k', className: 'la-settings-field' }, 'API Key', h('input', { type: 'password', autoComplete: 'new-password', value: apiKey, disabled: busy || !status.keyWritable, onChange: (e) => setApiKey(e.target.value) })),
        h('button', { key: 'b', type: 'button', className: 'la-btn', disabled: busy || !status.keyWritable || !apiKey.trim(), onClick: saveKey }, t('保存密钥'))] : []),
      check(d.enabled, busy, (v) => patchDecision({ enabled: v }), '启用决策模型加速'),
      h('div', { className: 'la-settings-sub' },
        check(d.statementCheck, busy || !d.enabled, (v) => patchDecision({ statementCheck: v }), '理解实时体检（靶图）'),
        check(d.materialRerank, busy || !d.enabled, (v) => patchDecision({ materialRerank: v }), '教材检索智能重排'),
        check(d.fastGrading, busy || !d.enabled, (v) => patchDecision({ fastGrading: v }), '判题快速通道（高置信免等待）')),
      h('label', { className: 'la-settings-field' },
        h('span', null, t('高置信门槛：{value}%', { value: Math.round(d.threshold * 100) })),
        h('input', { type: 'range', min: 0.7, max: 0.95, step: 0.05, value: d.threshold, disabled: busy || !d.enabled, onChange: (e) => patchDecision({ threshold: Number(e.target.value) }) })),
      h('details', { className: 'la-settings-adv' },
        h('summary', null, t('高级设置')),
        field('服务端点', 'url', d.endpoint, (v) => patchDecision({ endpoint: v })),
        field('模型名称', 'text', d.model, (v) => patchDecision({ model: v })))),
    h('div', { className: 'la-settings-group' },
      h('p', { className: 'la-eyebrow' }, t('练习界面')),
      check(form.ui.compactQuiz, busy, (v) => patchUi({ compactQuiz: v }), '精简练习卡（隐藏把握度与心流图）')),
    h('div', { className: 'la-settings-actions' },
      h('button', { type: 'button', className: 'la-action', disabled: busy, onClick: save }, t('保存设置')),
      h('button', { type: 'button', className: 'la-btn', disabled: busy || !status.keyConfigured, onClick: test }, t('测试连接')),
      !global && override ? h('button', { type: 'button', className: 'la-btn', disabled: busy, onClick: reset }, t('恢复为全局设置')) : null),
    notice ? h('p', { className: 'la-sub', role: 'status' }, notice) : null,
    error ? h('p', { role: 'alert', className: 'la-error' }, error) : null)
}
