// Run with node eval/material-search.mjs. No model, credentials or learner workspace.
// Time the actual material_search tool (including file reads) and verify the top 10
// against the stateless ranking on every query. Run the same script on each ref.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatBlockCitation, ingestMaterial, materialSearch } from '../src/host/ingest.js'
import { rankBlocks } from '../src/host/material-search.js'

const queries = ['闭包 scope', '边际成本', 'react hooks', '查询优化', 'SQL 索引', '沉没成本',
  '缓存失效', '队列调度', '订单 去重', '传递参数']
const blocks = Array.from({ length: 2000 }, (_, i) => ({
  n: i + 1,
  title: '练习 ' + (i + 1),
  text: (queries[i % queries.length] + ' 教材中的定义与案例。').repeat(1 + i % 3) +
    ' 请独立核对以下示例，解释你的判断，并说明什么时候结论会发生变化。 ' + queries[(i * 3 + 1) % queries.length],
}))
const cwd = await mkdtemp(join(tmpdir(), 'learn-retrieval-'))
const env = { cwd, now: () => new Date() }
const search = (query) => materialSearch.execute({ query, limit: 10 }, env)
try {
  await writeFile(join(cwd, 'demo.md'), blocks.map((b) => '# ' + b.title + '\n' + b.text).join('\n'))
  const result = await ingestMaterial.execute({ path: 'demo.md' }, env)
  const id = /id=(m-[a-z0-9]+)/.exec(result)[1]
  const documents = blocks.map((block) => ({ ref: id + '#' + block.n, block }))
  const start = performance.now()
  const first = await search(queries[0])
  const firstMs = performance.now() - start
  const meta = { id, title: 'demo.md', kind: 'markdown' }
  const expected = queries.map((query) => rankBlocks(documents, query).slice(0, 10)
    .map((h) => '- ' + h.ref + ' ' + formatBlockCitation(meta, h.block) + '：…' + h.snippet + '…').join('\n'))
  assert.equal(first, expected[0])
  const times = []
  for (let run = 0; run < 3; run++) {
    for (const [i, query] of queries.entries()) {
      const start = performance.now()
      const actual = await search(query)
      times.push(performance.now() - start)
      assert.equal(actual, expected[i])
    }
  }
  times.sort((a, b) => a - b)
  const mid = times.length / 2
  console.log({ blocks: blocks.length, queries: queries.length, samples: times.length, firstMs,
    medianMs: (times[mid - 1] + times[mid]) / 2, p95Ms: times[Math.ceil(times.length * 0.95) - 1] })
} finally { await rm(cwd, { recursive: true, force: true }) }
