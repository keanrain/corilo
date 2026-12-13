/** Append to the current notebook without replacing concurrent entries. */
import { NOTE_KINDS, computeLearnStats, exportNoteMarkdown, readNoteSnapshot, saveNoteSnapshot } from '../model.js'

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400, code: 'INVALID_REQUEST' })
}

function describeNote(view, saved) {
  const { intuition, entries, sources, legacyArchive } = view
  const title = view.title.replace(/[\r\n]+/g, ' ')
  const lines = [saved ? `活笔记 · 已记入「${title}」` : `活笔记 · 「${title}」（${entries.length} 条记录）`]
  if (intuition) lines.push(`核心直觉 ${intuition}`)
  if (sources.length) lines.push(`材料 ${sources.join('、')}`)
  for (const entry of entries) lines.push(`- [${entry.id} ${entry.kind}] ${entry.text}${entry.source ? `（${entry.source}）` : ''}`)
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
  async execute({ action, kpId, intuition, addEntries, removeEntryIds }, env) {
    const { cwd, decisionsActive } = env
    const now = env.now()
    let text
    if (action === 'export') {
      const { filename, markdown } = await exportNoteMarkdown(cwd, kpId)
      text = `活笔记 · 已导出 Markdown（${filename}）\n${markdown}`
    } else {
      if (!kpId || !['read', 'save'].includes(action)) invalid('learn_note(read/save) 需要 kpId。')
      let { view, revision } = await readNoteSnapshot(cwd, kpId, now)
      if (action === 'save') {
        const patch = { kpId, expected: revision }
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
        view = (await saveNoteSnapshot(cwd, patch, now)).view
      }
      text = describeNote(view, action === 'save')
    }
    return { text, stats: await computeLearnStats(cwd, now, { decisionsActive }) }
  },
}
