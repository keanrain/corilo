// Each file is an exclusive Notes create. Neither preview nor retry updates
// an existing file. The learning record stays in its original workspace.
export function noteName(title, prefix) {
  const clean = title.replace(/[\\/<>:"|?*\u0000-\u001f]/gu, ' ').replace(/\s+/gu, ' ').trim()
  return prefix + ' · ' + [...clean].slice(0, 50).join('') + '.md'
}

const canonical = name => name.normalize('NFC').toLowerCase()
const points = course => course.chapters.flatMap(chapter => chapter.kps)
const pending = (destination, id) => destination.editor?.snapshot().handoffs.has(
  JSON.stringify(['notes', destination.id, id]))

export async function previewBatch(course, destination, read, prefix, signal) {
  const names = new Set((await destination.browse('')).map(file => canonical(file.name)))
  const rows = []
  const seen = new Set()
  for (const { id, title } of points(course)) {
    signal.throwIfAborted()
    if (seen.has(id)) continue
    seen.add(id)
    const name = noteName(title, prefix)
    const row = { id, title, name }
    rows.push(row)
    try {
      if (pending(destination, id)) { row.status = 'pending'; continue }
      const { link, view, revision, detached } = await read('note/read', { kpId: id }, signal)
      if (detached) { row.status = 'changed'; continue }
      if (link) { row.status = 'linked'; continue }
      if (!view.intuition?.trim() && !view.entries.some(entry => entry.text.trim())) {
        row.status = 'empty'
        continue
      }
      if (names.has(canonical(name))) { row.status = 'duplicate'; continue }
      const copy = await read('note/export', { kpId: id, notebookOnly: true }, signal)
      if (!revision || copy.scope !== 'notebook' || copy.revision !== revision || copy.title !== title || !copy.markdown) {
        row.status = 'changed'
        continue
      }
      names.add(canonical(name))
      Object.assign(row, { status: 'ready', revision, markdown: copy.markdown })
    } catch {
      signal.throwIfAborted()
      row.status = 'readFailed'
    }
  }
  return rows
}

// A notebook revision excludes source references and their display labels.
// Re-render the export before both single and batch creates. A null result
// means the record can no longer be copied with the reviewed revision.
export async function currentMarkdown(read, kpId, revision) {
  const latest = await read('note/read', { kpId })
  if (latest.detached || latest.link || latest.revision !== revision) return null
  const copy = await read('note/export', { kpId, notebookOnly: true })
  if (copy.scope !== 'notebook' || copy.revision !== revision || typeof copy.markdown !== 'string') return null
  return copy.markdown || null
}

export async function exportBatch(rows, destination, read, progress) {
  const current = await read('map/read', {})
  const members = new Set(points(current.view).map(kp => kp.id))
  const report = []
  for (const { id, title, name, status, revision, markdown } of rows) {
    const result = { title, name, status }
    report.push(result)
    if (status !== 'ready') continue
    progress(name)
    if (!members.has(id) || pending(destination, id)) { result.status = 'changed'; continue }
    try {
      if (await currentMarkdown(read, id, revision) !== markdown) {
        result.status = 'changed'
        continue
      }
    } catch {
      result.status = 'readFailed'
      continue
    }
    try {
      const saved = await destination.create({ method: 'namedCopy', name, text: markdown })
      if (saved?.path !== name) throw new Error()
    } catch (error) {
      result.status = error?.code === 'occupied' ? 'duplicate' : 'unknown'
      continue
    }
    try {
      await read('note/link', { kpId: id, expected: revision, previous: null,
        link: { workspaceId: destination.id, path: name } })
      result.status = 'saved'
    } catch { result.status = 'unlinked' }
  }
  return report
}
