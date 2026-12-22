/** Append to the current notebook without replacing concurrent entries. */
import { NOTE_KINDS, computeLearnStats, exportNoteMarkdown, readNoteSnapshot, saveNoteSnapshot } from '../model.js'

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400, code: 'INVALID_REQUEST' })
}

function describeNote(view, saved, revision) {
  const { intuition, entries, sources, legacyArchive } = view
  const labels = view.sourceLabels ?? {}
  const cite = (ref) => labels[ref] ? `${labels[ref]} [${ref}]` : ref
  const title = view.title.replace(/[\r\n]+/g, ' ')
  const lines = [saved ? `学习记录 · 已记入「${title}」` : `学习记录 · 「${title}」（${entries.length} 条记录）`]
  lines.push('expected=' + revision)
  if (intuition) lines.push(`核心直觉 ${intuition}`)
  if (sources.length) lines.push(`材料 ${sources.map(cite).join('、')}`)
  for (const entry of entries) lines.push(`- [${entry.id} ${entry.kind}] ${entry.text}${entry.source ? `（${cite(entry.source)}）` : ''}`)
  if (legacyArchive) {
    lines.push('历史渐构记录（只读存档）')
    for (const model of legacyArchive.models) {
      lines.push(`- ${model.heading} ${model.statement} ${model.annotation}（${model.examples.length} 条示例）`)
    }
    for (const fact of legacyArchive.facts) lines.push(`- ${fact.prompt} ${fact.answer}`)
  }
  return lines.join('\n')
}

export const learnNote = {
  name: 'learn_note',
  description: 'Read or save one notebook by kpId. Set intuition, append up to 20 entries or remove specific entry ids. Export Markdown for one point or omit kpId for the whole course.',
  parameters: {
    action: { type: 'string', required: true, enum: ['read', 'save', 'export'] },
    kpId: { type: 'string' },
    expected: { type: 'string', description: 'Copy expected from learn_note(read) to change existing intuition or remove entries. Only new entries or the first note may omit it.' },
    intuition: { type: 'string', description: 'Current working understanding, up to 4000 characters.' },
    addEntries: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          kind: { type: 'string', required: true, enum: NOTE_KINDS },
          text: { type: 'string', required: true, description: 'Up to 1500 characters.' },
          source: { type: 'string', description: 'An imported block reference or HTTP(S) URL.' },
        },
      },
    },
    removeEntryIds: { type: 'array', items: { type: 'string' } },
  },
  isReadOnly: ({ action }) => action === 'read' || action === 'export',
  async execute({ action, kpId, expected, intuition, addEntries, removeEntryIds }, env) {
    const { cwd, decisionsActive } = env
    const now = env.now()
    let text, revision
    if (action === 'export') {
      const { filename, markdown } = await exportNoteMarkdown(cwd, kpId)
      text = `学习记录 · 已导出 Markdown（${filename}）\n${markdown}`
    } else {
      if (!kpId || !['read', 'save'].includes(action)) invalid('learn_note(read/save) 需要 kpId。')
      const current = await readNoteSnapshot(cwd, kpId)
      let { view } = current
      revision = current.revision
      if (action === 'save') {
        // Appends merge with the current notebook. Never silently replace
        // existing text using a revision obtained after the tutor's read.
        if (expected === undefined && (removeEntryIds?.length || (intuition !== undefined && (view.intuition || view.entries.length)))) {
          invalid('请先用 learn_note(read) 核对已有笔记，再传入返回的 expected。')
        }
        const patch = { kpId, expected: expected === undefined ? revision : expected }
        if (intuition !== undefined) patch.intuition = intuition
        if (addEntries !== undefined) {
          if (!Array.isArray(addEntries) || addEntries.length > 20) invalid('addEntries 每次最多 20 条。')
          patch.upsertEntries = addEntries.map((entry) => {
            if (!entry || !NOTE_KINDS.includes(entry.kind) || entry.id !== undefined) invalid('addEntries 仅可新增笔记。')
            const { kind, text, source } = entry
            if (source === '') invalid('请提供有效的材料来源。')
            return { kind, text, ...(source !== undefined ? { source } : {}) }
          })
        }
        if (removeEntryIds !== undefined) patch.removeEntryIds = removeEntryIds
        if (intuition === undefined && !addEntries?.length && !removeEntryIds?.length) invalid('请提供要保存的直觉或要增删的笔记。')
        const saved = await saveNoteSnapshot(cwd, patch, now)
        view = saved.view
        revision = saved.revision
      }
      text = describeNote(view, action === 'save', revision)
    }
    return { text, ...(revision && { revision }), stats: await computeLearnStats(cwd, now, { decisionsActive }) }
  },
}
