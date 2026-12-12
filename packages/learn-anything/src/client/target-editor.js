import * as react from 'react'
import { t, useUiLocale } from './locale.js'
const h = react.createElement
export const personal = (model) => (model.examples ?? []).filter((e) => e.origin === 'user' && e.tag !== 'v' && !e.checked)
export const editModels = (view) => view.models.map((m) => ({ id: m.id, statement: m.statement ?? '', annotation: m.annotation ?? '', examples: personal(m).map(({ id, input, output, polarity }) => ({ id, input, output, polarity })) }))
export async function targetRequest(action, sessionId, args, signal) {
  const response = await fetch(`/api/learn-anything/target/${action}`, { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, ...args }) })
  let result = null
  try { result = await response.json() } catch {}
  if (!response.ok || !result?.ok) throw new Error(result?.error?.message ?? t('保存失败，草稿已保留。'))
  return result.value
}
function ruleTemplate(model) {
  return model?.type === 'discriminative'
    ? t('只要同时满足【条件】，就属于「{concept}」；如果缺少【关键条件】，就不算。', { concept: model.concept ?? '' })
    : t('当「{input}」出现【变化】时，「{output}」会【如何变化】，因为【原因】。', { input: model?.input ?? '', output: model?.output ?? '' })
}
const HEALTH_TIPS = {
  statement_ready: '表述已涵盖核心条件与边界，可以保存并检验。',
  statement_check_accuracy: '核对一下判断方向是否与所学规律一致。',
  statement_too_close: '再换成你自己的日常说法，避免照抄原文。',
  statement_needs_trigger: '试着补上「什么情况下成立」的条件。',
  statement_needs_boundary: '试着补上「缺少什么或什么情况不算」的边界。',
}
const HEALTH_LABELS = { trigger: '触发条件', boundary: '适用边界', accurate: '逻辑方向', ownWords: '自己表述' }

export function TargetEditor(props) {
  return h(TargetEditorState, { ...props, key: `${props.sessionId ?? ''}\u0000${props.view.kp.id}` })
}
function TargetEditorState({ view, sessionId, onSaved, onNotifySaved, canSendPrompt = true }) {
  useUiLocale()
  const live = react.useRef(false)
  const checks = react.useRef(new Map())
  react.useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      for (const check of checks.current.values()) check.abort()
    }
  }, [])
  const [draft, setDraft] = react.useState(null)
  const [revision, setRevision] = react.useState(null)
  const [editingView, setEditingView] = react.useState(view)
  const [busy, setBusy] = react.useState(false)
  const [error, setError] = react.useState('')
  const [savedNotice, setSavedNotice] = react.useState(false)
  const [health, setHealth] = react.useState({})
  const modelOf = (id) => editingView.models.find((entry) => entry.id === id)
  const modelTitle = (id) => {
    const model = modelOf(id)
    return model?.concept ?? `${model?.input} → ${model?.output}`
  }
  const change = (id, patch) => {
    setDraft(draft.map((m) => m.id === id ? { ...m, ...patch } : m))
    if ('statement' in patch) {
      checks.current.get(id)?.abort()
      setHealth((prev) => ({ ...prev, [id]: undefined }))
    }
  }
  const open = async () => {
    setBusy(true); setError(''); setSavedNotice(false); setHealth({})
    try { const current = await targetRequest('read', sessionId, { kpId: view.kp.id }); setRevision(current.revision); setEditingView(current.view); setDraft(editModels(current.view)) }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const save = async () => {
    setBusy(true); setError('')
    try {
      const current = await targetRequest('save', sessionId, { kpId: view.kp.id, expected: revision, models: draft })
      if (live.current) { onSaved(current.view); setDraft(null); setSavedNotice(true) }
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const checkHealth = async (m) => {
    if (!m.statement.trim()) return
    checks.current.get(m.id)?.abort()
    const controller = new AbortController()
    checks.current.set(m.id, controller)
    setHealth((prev) => ({ ...prev, [m.id]: { busy: true } }))
    try {
      const res = await targetRequest('check', sessionId, { kpId: view.kp.id, modelId: m.id, statement: m.statement }, controller.signal)
      if (!controller.signal.aborted) setHealth((prev) => ({ ...prev, [m.id]: res }))
    } catch (e) {
      if (!controller.signal.aborted) setHealth((prev) => ({ ...prev, [m.id]: { error: e.message } }))
    } finally {
      if (checks.current.get(m.id) === controller) checks.current.delete(m.id)
    }
  }
  const onKeyDown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && draft && !busy) { event.preventDefault(); save() }
  }
  if (!sessionId) return null
  return h('div', { className: 'la-note-editor', onKeyDown },
    !draft ? h('div', { className: 'la-inline-cta' },
      h('button', { type: 'button', className: 'la-action', disabled: busy, onClick: open }, t('编辑我的理解')),
      savedNotice ? h('span', { role: 'status', className: 'la-muted' }, t('已保存')) : null,
      savedNotice && onNotifySaved ? h('button', { type: 'button', className: 'la-btn', disabled: !canSendPrompt, onClick: onNotifySaved }, t('发给导师检验')) : null) : h('div', null,
      h('p', { className: 'la-sub' }, t('直接写下你的理解。已验证的例子和成绩会保留。')),
      draft.map((m) => {
        const hState = health[m.id]
        return h('fieldset', { key: m.id, disabled: busy }, h('legend', null, modelTitle(m.id)),
          h('label', null, t('你的解释'), h('textarea', { value: m.statement, maxLength: 10000, onChange: (e) => change(m.id, { statement: e.target.value }) })),
          h('div', { className: 'la-note-tools' },
            h('button', { type: 'button', className: 'la-ctl', onClick: () => change(m.id, { statement: ruleTemplate(modelOf(m.id)) }) }, t('套用参考句式')),
            h('button', { type: 'button', className: 'la-btn', disabled: !m.statement.trim() || hState?.busy, onClick: () => checkHealth(m) }, hState?.busy ? t('体检中…') : t('快速体检'))),
          hState && !hState.busy && !hState.error ? h('div', { className: 'la-health', role: 'status' },
            h('div', { className: 'la-health-pills' }, (hState.checks ?? []).map((item) => h('span', { key: item.id, className: 'la-health-pill', 'data-ok': item.ok }, item.ok ? '✓ ' : '· ', t(HEALTH_LABELS[item.id] ?? item.id)))),
            h('p', { className: 'la-sub' }, t(HEALTH_TIPS[hState.summaryKey] ?? HEALTH_TIPS.statement_ready), ' · ', hState.mode === 'decision' ? t('决策模型 · {ms} ms', { ms: hState.latencyMs }) : t('本地快速检查'))) : null,
          hState?.error ? h('p', { role: 'alert', className: 'la-sub' }, hState.error) : null,
          h('label', null, t('个人批注'), h('textarea', { value: m.annotation, maxLength: 10000, onChange: (e) => change(m.id, { annotation: e.target.value }) })),
          m.examples.map((e, n) => h('div', { key: n, className: 'la-note-ex' },
            ...['input', 'output'].map((key) => h('label', { key }, t(key === 'input' ? '例子输入' : '例子输出'), h('textarea', { value: e[key], maxLength: 10000, onChange: (event) => change(m.id, { examples: m.examples.map((x, j) => j === n ? { ...x, [key]: event.target.value } : x) }) }))),
            h('div', { className: 'la-note-ex-foot' },
              h('select', { 'aria-label': t('例子类型'), value: e.polarity ?? '', onChange: (event) => change(m.id, { examples: m.examples.map((x, j) => j === n ? { ...x, polarity: event.target.value || undefined } : x) }) }, h('option', { value: '' }, t('未分类')), h('option', { value: 'pos' }, t('正例')), h('option', { value: 'neg' }, t('反例'))),
              h('button', { type: 'button', className: 'la-ctl la-ctl-danger', onClick: () => change(m.id, { examples: m.examples.filter((_, j) => j !== n) }) }, t('删除个人例子'))))),
          h('button', { type: 'button', className: 'la-btn', disabled: m.examples.length >= 100, onClick: () => change(m.id, { examples: [...m.examples, { input: '', output: '' }] }) }, t('添加个人例子')))
      }),
      h('div', { className: 'la-inline-cta' },
        h('button', { type: 'button', className: 'la-action', disabled: busy, title: t('快捷键：Ctrl/⌘ + Enter'), onClick: save }, t('保存笔记')),
        h('button', { type: 'button', className: 'la-btn', disabled: busy, onClick: () => { setDraft(null); setError('') } }, t('取消编辑')))),
    error ? h('p', { role: 'alert' }, error) : null)
}
