// Human-owned notes use authenticated UI actions, never model-authored tool arguments.
import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import * as store from './store.js'
import { saveKp } from './tools/shared.js'
import { RETRY_LABEL } from './retry.js'
import { publicExamples, targetMapView, correctionLedger, parseView } from './render.js'
import { checkStatementHealth } from './decision.js'
import { LEVEL_LABEL } from './mastery.js'

const fail = (message, status = 400) => Object.assign(new Error(message), { status })
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export async function checkLearningPaths(cwd, kpId) {
  await store.validateStorePaths(cwd)
  const p = store.paths(cwd)
  if (kpId) store.safeId(kpId)
  if (await store.backend(cwd) !== 'legacy') return
  for (const path of [p.root, p.kpDir]) {
    const stat = await lstat(path)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('Linked learning data cannot be edited')
  }
  if (kpId) {
    const stat = await lstat(p.kp(kpId))
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw fail('Linked learning data cannot be edited')
  }
  // Both reading and saving return the evidence-backed map. Reject an unsafe
  // log before a save can write notes and then fail while preparing its receipt.
  for (const logPath of [p.verifications, p.diagnoses]) {
    try {
      const stat = await lstat(logPath)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw fail('Linked learning data cannot be edited')
    } catch (e) { if (e.code !== 'ENOENT') throw e }
  }
}
export function readTargetMap(cwd, kpId) {
  return store.withWorkspaceRead(cwd, () => readTargetMapSnapshot(cwd, kpId))
}
async function readTargetMapSnapshot(cwd, kpId) {
  await checkLearningPaths(cwd, kpId)
  const kp = await store.requireKp(cwd, kpId)
  return { revision: hash(kp), view: parseView(targetMapView(kp, await store.readJsonl(store.paths(cwd).verifications))) }
}
export function exportTargetMarkdown(cwd, kpId) {
  return store.withWorkspaceRead(cwd, () => exportTargetMarkdownSnapshot(cwd, kpId))
}
async function exportTargetMarkdownSnapshot(cwd, kpId) {
  await checkLearningPaths(cwd, kpId)
  const p = store.paths(cwd)
  const kp = await store.requireKp(cwd, kpId)
  const verifications = (await store.readJsonl(p.verifications)).filter((v) => v.kpId === kp.id)
  const { ledger } = correctionLedger(kp, verifications)
  const byModel = Map.groupBy(verifications, (v) => v.modelId)
  const lines = [`# ${kp.title}`, '', `- 掌握度：${LEVEL_LABEL[kp.mastery ?? 'none'] ?? kp.mastery ?? 'none'} · 阶段：${kp.phase}`]
  if (kp.sources?.length) lines.push(`- 参考资料：${kp.sources.join('、')}`)
  // Learner answers are untrusted Markdown. Render them literally, including
  // in exported files subsequently opened in a Markdown viewer.
  const literal = (value) => String(value ?? '').replace(/[\r\n]+/gu, ' ').replace(/[\\\u0060*_[\]<>()!|#]/gu, '\\$&')
  if (ledger.length) {
    lines.push('', '## 误区账本 · 错题回看')
    for (const item of ledger) {
      lines.push('- ' + RETRY_LABEL[item.status] + ' · ' + literal(item.question))
      const model = kp.models?.find((m) => m.id === item.modelId)
      const label = model?.concept || (model?.input && model.output ? `${model.input} → ${model.output}` : '')
      const target = item.kind === 'information' ? '记忆卡' : ['知识', literal(label)].filter(Boolean).join(' · ')
      lines.push('  - ' + target + (item.highConfidence ? ' · 曾选「稳」却答错' : ''))
      if (item.answer) lines.push('  - 当时的回答 · ' + literal(item.answer.replace(/^· /u, '')))
      if (item.correction) {
        lines.push('  - 规律 · ' + literal(item.correction.rule), '  - 反例 · ' + literal(item.correction.counterexample))
      }
      if (item.latest) {
        lines.push('  - 最近一题 · ' + literal(item.latest.question))
        if (item.latest.answer) lines.push('  - 最近的回答 · ' + literal(item.latest.answer.replace(/^· /u, '')))
      }
    }
  }
  if (kp.kind === 'information') {
    const shown = new Set(ledger.flatMap((item) => [item.question, item.latest?.question]))
    const prompts = (kp.facts ?? []).map((fact) => fact.prompt ?? fact.id).filter((prompt) => !shown.has(prompt))
    if (prompts.length) lines.push('', '## 记忆卡要点', ...prompts.map((prompt) => '- ' + literal(prompt)))
  }
  for (const model of kp.models ?? []) {
    const title = model.type === 'discriminative' ? `判别「${model.concept}」` : `联结「${model.input}」→「${model.output}」`
    lines.push('', `## ${title}（${LEVEL_LABEL[model.mastery ?? 'none'] ?? model.mastery ?? 'none'}）`)
    lines.push('', `**我的理解**：${model.targetMap.statement?.text ?? '（暂未填写）'}`)
    if (model.targetMap.annotation) lines.push('', `**个人批注**：${model.targetMap.annotation}`)
    const history = model.targetMap.statement?.history ?? []
    if (history.length) {
      lines.push('', '### 理解演进史')
      history.forEach((h, i) => lines.push(`${i + 1}. ${h.at ? `\`${h.at.slice(0, 10)}\` ` : ''}${h.text}`))
      if (model.targetMap.statement?.text) lines.push(`${history.length + 1}. 当前：${model.targetMap.statement.text}`)
    }
    const examples = publicExamples(model, byModel.get(model.id) ?? [])
    if (examples.length) {
      lines.push('', '### 正反例整理')
      for (const e of examples) {
        const kind = e.polarity === 'pos' ? '正例' : e.polarity === 'neg' ? '反例' : '例子'
        const origin = { user: '本人', material: '教材', ai: '导师', verification: '验证时的回答' }[e.origin]
        const source = [origin, ...(e.sources ?? (e.source ? [e.source] : []))].filter(Boolean).map(literal).join(' · ')
        lines.push(`- [${kind}${e.checked ? ' · 已校验' : ''}] ${literal(e.input)} → ${literal(e.output)}${source ? ' · ' + source : ''}`)
      }
    }
  }
  return { kpId: kp.id, title: kp.title, filename: `${kp.id}.md`, markdown: lines.join('\n') }
}
export async function checkTargetStatement(cwd, args, signal) {
  const statement = text(args?.statement)
  if (!statement.trim()) throw fail('请先写下你的理解再检查')
  const model = await store.withWorkspaceRead(cwd, async () => {
    await checkLearningPaths(cwd, args.kpId)
    const kp = await store.requireKp(cwd, args.kpId)
    return store.findModel(kp, args.modelId)
  })
  return checkStatementHealth({ cwd, model, statement, signal })
}
function text(value, max = 10000) {
  if (typeof value !== 'string' || value.length > max) throw fail('Invalid note text')
  return value
}
export function saveTargetMap(cwd, args, now = () => new Date()) {
  return store.withWorkspaceWrite(cwd, () => saveTargetMapSnapshot(cwd, args, now))
}
async function saveTargetMapSnapshot(cwd, args, now) {
  await checkLearningPaths(cwd, args.kpId)
  const kp = await store.requireKp(cwd, args.kpId)
  if (typeof args.expected !== 'string' || args.expected !== hash(kp)) throw fail('Notes changed. Reopen the editor to load the latest version; your draft is retained.', 409)
  if (!Array.isArray(args.models) || args.models.length !== kp.models.length) throw fail('Invalid models')
  const verifications = await store.readJsonl(store.paths(cwd).verifications)
  const seen = new Set()
  for (const edit of args.models) {
    if (!edit || Object.keys(edit).some((key) => !['id', 'statement', 'annotation', 'examples'].includes(key)) || seen.has(edit.id)) throw fail('Invalid model edit')
    seen.add(edit.id)
    const model = store.findModel(kp, edit.id)
    const statement = text(edit.statement)
    const annotation = text(edit.annotation)
    if (!Array.isArray(edit.examples) || edit.examples.length > 100) throw fail('Too many examples')
    // Preserve existing example identity and metadata on an unrelated note edit.
    // IDs are accepted only for this model's editable personal examples; a
    // submitted ID can never replace a verified/material/other-model example.
    const personal = new Map(model.targetMap.examples.filter((e) => e.origin === 'user' && e.tag !== 'v' && !e.checked).map((e) => [e.id, e]))
    const used = new Set()
    const examples = edit.examples.map((e) => {
      if (!e || Object.keys(e).some((key) => !['id', 'input', 'output', 'polarity'].includes(key)) || !['pos', 'neg', undefined].includes(e.polarity)) throw fail('Invalid personal example')
      const input = text(e.input), output = text(e.output)
      let previous
      if (e.id !== undefined) {
        if (typeof e.id !== 'string' || used.has(e.id) || !personal.has(e.id)) throw fail('Invalid personal example id')
        used.add(e.id)
        previous = personal.get(e.id)
      }
      if (previous && input === previous.input && output === previous.output && e.polarity === previous.polarity) return previous
      const next = { ...(previous ?? {}), id: previous?.id ?? store.newId('personal'), input, output, polarity: e.polarity, tag: previous?.tag ?? 'e', origin: 'user', checked: false, at: now().toISOString() }
      // Changed text no longer carries an old explanation/citation as support.
      delete next.reasoning; delete next.source; delete next.sources
      return next
    })
    const prev = model.targetMap.statement
    if (statement !== (prev?.text ?? '')) model.targetMap.statement = {
      text: statement, source: 'user', verified: true, entry: 'direct-edit', at: now().toISOString(),
      history: prev ? [...(prev.history ?? []), { text: prev.text, at: prev.at }] : [],
    }
    model.targetMap.annotation = annotation
    model.targetMap.examples = [...model.targetMap.examples.filter((e) => e.origin !== 'user' || e.tag === 'v' || e.checked), ...examples]
  }
  await saveKp({ cwd, now }, kp)
  return { revision: hash(kp), view: parseView(targetMapView(kp, verifications)) }
}
