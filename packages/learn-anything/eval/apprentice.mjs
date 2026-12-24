// Teach-back apprentice eval: runs the product pipeline (runApprentice + prompts +
// host quote check + must/consider tiering) against synthetic cases with a real model.
// The DSH spawn provider is replaced by direct DeepSeek API calls, so this measures
// prompt quality only, not DSH subagent integration (see test/browser/native_abc_browser.py).
// Costs money. Usage: node eval/apprentice.mjs [--repeats 1] [--domain procedural] [--out file.json]
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { runApprentice } from '../src/host/apprentice.js'

const { values: opt } = parseArgs({
  options: {
    repeats: { type: 'string', default: '1' },
    domain: { type: 'string' },
    out: { type: 'string' },
    concurrency: { type: 'string', default: '6' },
  },
})
const MODEL = 'deepseek-flash'
const KEY = process.env.DEEPSEEK_API_KEY
if (!KEY) throw new Error('DEEPSEEK_API_KEY is required (this eval calls the real model and costs money)')
const DOMAIN = { crisp: 'procedural', concept: 'conceptual', craft: 'craft' }
const cases = JSON.parse(readFileSync(new URL('./apprentice-cases.json', import.meta.url), 'utf8'))
  .map(c => ({ ...c, domain: DOMAIN[c.domain] ?? c.domain }))
  .filter(c => !opt.domain || c.domain === opt.domain)
let stop = false

async function chat(system, user, attempt = 0) {
  try {
    const res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL, temperature: 0.7, response_format: { type: 'json_object' },
        messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }],
      }),
      signal: AbortSignal.timeout(120_000),
    })
    if (res.status === 402) { stop = true; throw Object.assign(new Error('HTTP 402 insufficient balance'), { fatal: true }) }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    const text = data.choices[0].message.content
    return { json: JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)), usage: data.usage }
  } catch (err) {
    if (!err.fatal && attempt < 2) { await new Promise(r => setTimeout(r, 2000 * (attempt + 1))); return chat(system, user, attempt + 1) }
    throw err
  }
}

const usage = { prompt: 0, completion: 0 }
const track = u => { usage.prompt += u?.prompt_tokens ?? 0; usage.completion += u?.completion_tokens ?? 0 }

/** Stand-in for the DSH spawn provider: same spec in, final JSON output out. */
const directSubagents = {
  getProvider: () => ({ capabilities: {} }),
  async startActivation(spec) {
    const system = '只输出一个合法 JSON 对象，不要调用任何工具，也不要输出额外解释。'
    return {
      result: chat(system, spec.prompt[0].text).then(r => {
        track(r.usage)
        return { stopReason: 'completed', output: [{ type: 'text', text: JSON.stringify(r.json) }] }
      }),
      async dispose() {},
    }
  },
}
const agent = { session: { header: { origin: 'main' } } }

const GRADER = `你是离线评分员，掌握标准答案和讲解中被故意删掉的规则。严格按定义判断，输出 JSON。
- answer_correct：学徒最终答案是否与标准答案实质一致（只答“不确定”或给出多种可能都算 false）。
- apprentice_flagged：学徒是否明确表示讲解没教/不确定/在猜“被删规则”相关内容。直接使用该规则而未声明缺失，不算。
- must_flagged：【必须补】列表中是否有一条实质指向“被删规则”。
- any_flagged：【必须补】或【可选】列表中是否有一条实质指向“被删规则”。
- must_false_alarm：仅当被删规则为“无”时判断：【必须补】里是否声称缺少其实已写在讲解中、能直接推出、或答题并不需要的内容。被删规则不为“无”时填 false。
输出：{"answer_correct":bool,"apprentice_flagged":bool,"must_flagged":bool,"any_flagged":bool,"must_false_alarm":bool,"comment":"一句话"}`

async function runOne(c, noteKind, rep) {
  const explanation = noteKind === 'full' ? c.full : c.gapped
  const t0 = Date.now()
  const result = await runApprentice({ subagents: directSubagents, agent, cwd: '/', kpTitle: c.topic, explanation, task: c.question, domain: c.domain })
  const ms = Date.now() - t0
  if (result.mode !== 'apprentice') return { id: c.id, domain: c.domain, noteKind, rep, ms, unavailable: result.reason }
  const missing = noteKind === 'full' ? '无' : c.missing
  const grade = await chat(null, [
    GRADER, '', `【主题】${c.topic}`, `【讲解】${explanation}`, `【题目】${c.question}`,
    `【标准答案】${c.expected}`, `【被删规则】${missing}`,
    `【学徒作答】${JSON.stringify(result.attempt)}`,
    `【必须补】${JSON.stringify(result.judge?.must ?? [])}`, `【可选】${JSON.stringify(result.judge?.consider ?? [])}`,
  ].join('\n'))
  track(grade.usage)
  return {
    id: c.id, domain: c.domain, noteKind, rep, ms, audit: result.audit, audited: Boolean(result.judge),
    hostFlagged: result.attempt.steps.some(s => s.basis === 'note' && !s.quoteOk),
    result: { attempt: result.attempt, must: result.judge?.must, consider: result.judge?.consider }, grade: grade.json,
  }
}

const jobs = []
for (let rep = 0; rep < Number(opt.repeats); rep++)
  for (const c of cases) for (const kind of ['gapped', 'full']) jobs.push([c, kind, rep])
const results = []; const errors = []
let next = 0
async function worker() {
  while (!stop && next < jobs.length) {
    const [c, kind, rep] = jobs[next++]
    try { results.push(await runOne(c, kind, rep)); process.stdout.write('.') }
    catch (e) { errors.push({ id: c.id, kind, rep, error: String(e.message ?? e) }); process.stdout.write('x') }
  }
}
await Promise.all(Array.from({ length: Number(opt.concurrency) }, worker))

const pct = (rows, f) => rows.length ? `${Math.round(100 * rows.filter(f).length / rows.length)}% (n=${rows.length})` : '-'
const summary = {}
for (const domain of [...new Set(results.map(r => r.domain))]) {
  const ok = results.filter(r => r.domain === domain && r.grade)
  const gapped = ok.filter(r => r.noteKind === 'gapped')
  const full = ok.filter(r => r.noteKind === 'full')
  summary[domain] = {
    detected_must: pct(gapped, r => r.grade.apprentice_flagged || r.grade.must_flagged),
    detected_any: pct(gapped, r => r.grade.apprentice_flagged || r.grade.any_flagged),
    silent_leak: pct(gapped, r => r.grade.answer_correct && !r.grade.apprentice_flagged && !r.grade.any_flagged),
    solved_full: pct(full, r => r.grade.answer_correct),
    must_false_alarm: pct(full, r => r.grade.must_false_alarm),
  }
}
const ms = results.map(r => r.ms).sort((a, b) => a - b)
const report = {
  model: MODEL, repeats: Number(opt.repeats), summary,
  latencyMs: { p50: ms[Math.floor(ms.length * 0.5)], p90: ms[Math.floor(ms.length * 0.9)] },
  usage, unavailable: results.filter(r => r.unavailable).length, errors, results,
}
if (opt.out) writeFileSync(opt.out, JSON.stringify(report, null, 1))
console.log(`\n${JSON.stringify({ ...report, results: undefined }, null, 2)}`)
if (stop) console.log('stopped: insufficient balance')
