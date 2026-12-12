// Dependency-free lexical retrieval. Segment both documents and queries identically.
import { createHash } from 'node:crypto'

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const STOP_WORDS = new Set('的 了 与 和 或 是 在 将 把 被 对 及 一个 这 那 什么 如何 怎么 区别 the a an and or of to in is are'.split(' '))
export function searchTerms(text) {
  return [...segmenter.segment(text.normalize('NFKC').toLowerCase())]
    .filter((part) => part.isWordLike && !STOP_WORDS.has(part.segment))
    .map((part) => part.segment)
}

export function blockHash(blocks) {
  return createHash('sha256').update(JSON.stringify(blocks)).digest('hex')
}

function statistics(block) {
  const words = searchTerms(`${block.title} ${block.text}`)
  const counts = new Map()
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
  return { counts, length: words.length }
}

// Bound retained source characters and Map entries separately. One unit per
// block also bounds empty blocks. Oversized imports can still be searched.
export function createMaterialIndexer({ maxMaterials = 16, maxChars = 4_000_000, maxEntries = 200_000 } = {}) {
  const cache = new Map()
  let chars = 0, entries = 0
  function remove(key) {
    const old = cache.get(key)
    chars -= old.chars
    entries -= old.entries
    cache.delete(key)
  }
  return (path, revision, blocks) => {
    const size = blocks.reduce((n, b) => n + String(b.title).length + b.text.length, 0)
    const previous = cache.get(path)
    if (!blocks.length || size > maxChars || blocks.length > maxEntries || maxMaterials < 1) {
      if (previous) remove(path)
      return blocks.map(statistics)
    }
    const hash = blockHash(blocks)
    if (previous && previous.revision === revision && previous.hash === hash) {
      cache.delete(path)
      cache.set(path, previous)
      return previous.stats
    }
    if (previous) remove(path)
    const stats = blocks.map(statistics)
    const count = stats.reduce((n, stat) => n + 1 + stat.counts.size, 0)
    if (count > maxEntries) return stats
    while (cache.size >= maxMaterials || chars + size > maxChars || entries + count > maxEntries) {
      remove(cache.keys().next().value)
    }
    cache.set(path, { revision, hash, stats, chars: size, entries: count })
    chars += size
    entries += count
    return stats
  }
}

export function rankBlocks(documents, query) {
  const terms = searchTerms(query)
  if (!terms.length) return []
  return rankIndexed(documents.map((doc) => ({ ...doc, ...statistics(doc.block) })), terms)
}

// Compute BM25 over the requested corpus each time, including when switching
// between one historical edition and all current materials.
export function rankIndexed(docs, words, limit = Infinity) {
  const terms = [...new Set(words)]
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / (docs.length || 1) || 1
  const idf = new Map(terms.map((term) => {
    const df = docs.reduce((n, doc) => n + Number(doc.counts.has(term)), 0)
    return [term, Math.log(1 + (docs.length - df + 0.5) / (df + 0.5))]
  }))
  const hits = []
  for (const doc of docs) {
    let score = 0
    for (const term of terms) {
      const tf = doc.counts.get(term)
      if (tf) score += idf.get(term) * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * doc.length / average))
    }
    if (score > 0) hits.push({ ...doc, score })
  }
  hits.sort((a, b) => b.score - a.score || a.ref.localeCompare(b.ref))
  return hits.slice(0, limit).map((doc) => {
    const lower = doc.block.text.normalize('NFKC').toLowerCase()
    const positions = terms.map((term) => lower.indexOf(term)).filter((at) => at >= 0)
    const at = positions.length ? Math.min(...positions) : 0
    return { ...doc, snippet: doc.block.text.slice(Math.max(0, at - 60), at + 120).replace(/\s+/g, ' ') }
  })
}
