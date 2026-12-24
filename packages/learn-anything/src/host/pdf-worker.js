import { parentPort, workerData } from 'node:worker_threads'

async function outlineStarts(pdf) {
  try {
    const outline = await pdf.getOutline()
    if (!outline?.length) return []
    const starts = []
    for (const item of outline) {
      let dest = item.dest
      if (typeof dest === 'string') dest = await pdf.getDestination(dest)
      if (!Array.isArray(dest) || !dest[0]) continue
      const index = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0])
      starts.push({ title: item.title.trim() || `第 ${index + 1} 页`, page: index + 1 })
    }
    return starts.sort((a, b) => a.page - b.page).filter((s, i, all) => i === 0 || s.page !== all[i - 1].page)
  } catch {
    return []
  }
}

async function run() {
  const bytes = workerData instanceof Uint8Array ? workerData : new Uint8Array(workerData)
  const { getDocumentProxy, extractText } = await import('unpdf')
  const pdf = await getDocumentProxy(bytes)
  const { totalPages, text } = await extractText(pdf, { mergePages: false })
  const pages = text.map((t) => t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim())
  if (!pages.some((p) => p.length > 0)) {
    throw new Error('this PDF has no extractable text (likely scanned images); OCR is not supported yet — ask the learner for a text version')
  }
  const starts = await outlineStarts(pdf)
  let sections
  if (starts.length >= 2) {
    sections = starts.map((s, i) => {
      const end = (starts[i + 1]?.page ?? totalPages + 1) - 1
      const last = Math.max(s.page, end)
      return { title: s.title, loc: `p.${s.page}–${last}`, text: pages.slice(s.page - 1, last).join('\n\n') }
    })
    if (starts[0].page > 1) {
      sections.unshift({ title: '前置页', loc: `p.1–${starts[0].page - 1}`, text: pages.slice(0, starts[0].page - 1).join('\n\n') })
    }
  } else {
    sections = []
    for (let i = 0; i < pages.length; i += 5) {
      const last = Math.min(i + 5, pages.length)
      sections.push({ title: `第 ${i + 1}–${last} 页`, loc: `p.${i + 1}–${last}`, text: pages.slice(i, last).join('\n\n') })
    }
  }
  return { title: '', sections: sections.filter((s) => s.text.trim()) }
}

run().then(
  (result) => parentPort.postMessage({ ok: true, result }),
  (error) => parentPort.postMessage({ ok: false, message: error?.message || String(error) }),
)
