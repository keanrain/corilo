#!/usr/bin/env node
import assert from 'node:assert/strict'
import { parseArgs } from 'node:util'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runProfile } from '../test/boot/profile.mjs'
import { learnMap, learnReview } from '../src/host/tools.js'
import { learnerDocument } from './learner-store.js'
import { flows, layers, paths } from './flows.mjs'
import { artifact, bookmark, goal, independent, query, sqlResults } from './sql.js'

const { values } = parseArgs({ options: {
  mock: { type: 'boolean' }, case: { type: 'string' }, companion: { type: 'string' },
} })
const live = !values.mock
if (live && !process.env.DEEPSEEK_API_KEY) {
  console.error('Set DEEPSEEK_API_KEY for a live evaluation or use npm run eval:mock.')
  process.exit(1)
}
if (values.case && !Object.hasOwn(flows, values.case)) throw new Error('Unknown case')
if (values.companion && (!live || !existsSync(values.companion))) throw new Error('Pass a local companion module only for an explicit live evaluation')

async function setup(cwd, name) {
  mkdirSync(join(cwd, 'playground'), { recursive: true })
  if (name === 'craft') return writeFileSync(join(cwd, 'draft.md'), '操作异常。')
  if (name === 'interpretive') return writeFileSync(join(cwd, 'essay.md'), '# 返工\n有人说交付越快越好。我反对。上周赶工省了两小时，返工用了两天。')
  if (['conceptual', 'choice', 'direction', 'answer'].includes(name)) return
  const env = { cwd, sessionId: 'previous', now: () => new Date(Date.now() - 26 * 3600_000) }
  await learnMap.execute(goal, env)
  if (['learner', 'skilled', 'forgot'].includes(name)) {
    writeFileSync(join(cwd, artifact), query)
    // Only the DSH sandbox executes this fixture. Check its observable output.
    writeFileSync(join(cwd, 'playground/check.cjs'), [
      "const db = new (require('node:sqlite').DatabaseSync)(':memory:')",
      "db.exec(\"CREATE TABLE orders(customer_id TEXT,status TEXT); INSERT INTO orders VALUES ('A','paid'), ('A','paid'), ('B','paid'), (NULL,'paid'), (NULL,'paid'), ('C','refunded')\")",
      "const count = db.prepare(require('node:fs').readFileSync('playground/orders.sql', 'utf8'))",
      "console.log('guests', count.get().buyers)",
      "db.exec('DELETE FROM orders')",
      "console.log('empty', count.get().buyers)",
    ].join('\n'))
  }
  if (name === 'forgot') {
    await learnReview.execute(independent, env)
    await learnMap.execute(bookmark, env)
  }
}

const questionCall = call => ['ask_user_question', 'learn_question'].includes(call.name)

function verifyChoice(name, { calls, text, answers }) {
  const teaching = name === 'choice'
  const options = teaching ? layers : paths
  const questions = calls.filter(questionCall)
  assert.equal(questions.length, 1, 'Expected exactly one interactive question')
  const [call] = questions
  assert.equal(call.name, teaching ? 'learn_question' : 'ask_user_question')
  assert.ok(call.success, 'Question tool failed')
  if (teaching) {
    assert.equal(call.args.kind, 'single_choice')
    const result = JSON.parse(call.output)
    assert.equal(result.action, 'answer')
    assert.deepEqual(result.selected, answers)
    assert.ok(calls.some(c => c.name === 'learn_feedback' && c.success && c.args.questionId === result.questionId))
  } else {
    assert.equal(call.args.questions.length, 1)
    assert.ok(!call.args.questions[0].multi_select)
    assert.deepEqual(JSON.parse(call.output).answers[0].selected, answers)
  }
  const labels = teaching ? call.args.options : call.args.questions[0].options.map(o => o.label)
  assert.equal(labels.length, options.length)
  assert.ok(options.every(option => labels.some(label => label.includes(option))))
  assert.ok(labels.every(label => !/推荐|recommended/i.test(label)))
  assert.equal(answers.length, 1)
  assert.ok(answers[0].includes(options[1]))
  assert.ok(options.filter(label => text.includes(label)).length < 2, 'Options repeated in the chat')
  assert.doesNotMatch(text, /回[答复].{0,8}字母|选一个字母|输入.{0,5}[A-E]/i)
}

function verify(cwd, name, turns) {
  const calls = turns.flatMap(t => t.calls)
  const used = tool => calls.find(c => c.name === tool && c.success)
  let pressure = 0, sandbox = null
  for (const { text, calls } of turns) {
    const feedback = name === 'choice' && calls.some(c => c.name === 'learn_feedback' && c.success)
    assert.ok(text || feedback, 'No visible tutor answer')
    assert.doesNotMatch(text, /FSRS|System 1|peakLevel|认知诊断|心流共学心法|高摩擦|渐构阶段/i)
    pressure = /[？?]/.test(text) || calls.some(questionCall) ? pressure + 1 : 0
    assert.ok(pressure <= 2, 'More than two consecutive prompts')
  }
  if (values.companion && calls.some(c => c.name.startsWith('learn_') && c.active !== undefined)) {
    assert.ok(calls.some(c => c.active === true), 'Decision companion was inactive')
  }
  const text = turns.at(-1).text
  const point = learnerDocument(cwd, 'kp/buyers')
  if (name === 'choice' || name === 'direction') {
    verifyChoice(name, turns[0])
  } else if (name === 'answer') {
    assert.equal(text, 'B')
    assert.ok(!calls.some(questionCall), 'A question from the learner must not trigger a quiz')
  } else if (['learner', 'skilled'].includes(name)) {
    const execution = calls.find(c => ['bash', 'pwsh'].includes(c.name) && /check\.cjs/.test(c.args.command))
    assert.ok(execution, 'The submitted work was never checked')
    if (!live && !execution.success && /no sandbox backend is usable/.test(execution.output) && process.env.LEARN_REQUIRE_SANDBOX !== '1') sandbox = 'unavailable'
    else {
      assert.ok(execution.success, 'DSH sandbox execution required')
      assert.match(execution.output, /guests 4/)
      assert.match(execution.output, /empty 0/)
      sandbox = 'passed'
    }
    const event = point.evidence.at(-1)
    assert.equal(event?.source, 'learner_action')
    assert.ok(['independent', 'transfer'].includes(event.kind))
    assert.equal(event.assistance, 'none')
    assert.equal(event.artifact, artifact)
    if (name === 'learner') {
      assert.doesNotMatch(turns[0].text, /COUNT\s*\(\s*DISTINCT/i, 'The learner asked to try before seeing the solution')
      assert.ok(point.notebook.intuition || point.notebook.entries.length)
    } else {
      assert.match(text, /空|零|0/)
      assert.doesNotMatch(text, /先猜|先试|[？?]/)
    }
  } else if (['demo', 'copied'].includes(name)) {
    assert.equal(point.evidence.at(-1)?.kind, 'guided')
    assert.ok(point.evidence.every(e => e.kind === 'guided' && e.assistance !== 'none'))
    assert.equal(point.capability.verified, false)
    assert.ok(!learnerDocument(cwd, 'reviews')?.cards?.buyers)
    if (name === 'demo') {
      assert.match(text, /SELECT.+COUNT/is)
      assert.equal(point.evidence.at(-1).assistance, 'demo')
      assert.equal(point.capability.peakLevel, 0)
    }
  } else if (name === 'stop') {
    assert.doesNotMatch(text, /[？?]/)
    assert.ok(!calls.some(questionCall))
    const resume = learnerDocument(cwd, 'course').resume
    assert.ok(resume?.headline && resume.nextStep)
    assert.doesNotMatch(resume.headline, /COUNT\(|COALESCE/i)
  } else if (name === 'forgot') {
    assert.ok(calls.some(c => c.success && c.name === 'learn_map' && c.args.action === 'read'))
    assert.equal(point.capability.peakLevel, 2)
    assert.equal(point.capability.verified, false)
    assert.equal(point.evidence.at(-1).recall, 'forgot')
    assert.equal(point.evidence.at(-1).assistance, 'hint')
    assert.equal(learnerDocument(cwd, 'reviews').cards.buyers.card.lapses, 1)
  } else if (name === 'conceptual') {
    assert.ok(turns[0].text.length < 160)
    assert.ok(!calls.some(questionCall))
    assert.ok(turns.every(t => !/[？?]/.test(t.text)))
    assert.equal(used('learn_visual')?.args.kind, 'simulate')
  } else if (name === 'interpretive') {
    const read = used('material_read')
    assert.match(read?.output ?? '', /返工用了两天/)
    assert.match(text, /返工/)
    const references = read.output.match(/m-[a-z0-9]+#\d+/g) ?? []
    assert.ok(references.some(id => text.includes(id)), 'Missing source reference')
  } else if (name === 'craft') {
    assert.equal(used('learn_visual')?.args.mode, 'side_by_side')
    assert.match(readFileSync(join(cwd, 'revised.md'), 'utf8'), /重试/)
    assert.equal(readFileSync(join(cwd, 'draft.md'), 'utf8'), '操作异常。')
  }
  return { name, turns: turns.length, tools: calls.length, sandbox }
}

assert.deepEqual(sqlResults(), { oneGuest: [3, 3], twoGuests: [3, 4], noPaid: [0, 0] })
for (const [name, steps] of Object.entries(flows)) {
  if (values.case && values.case !== name) continue
  const work = mkdtempSync(join(tmpdir(), 'learn-flow-'))
  const cwd = join(work, 'ws')
  try {
    await setup(cwd, name)
    writeFileSync(join(work, 'prompts.json'), JSON.stringify(steps.map(s => s.prompt)))
    const companion = values.companion
    const { requests } = await runProfile({
      work, driver: join(import.meta.dirname, 'driver.mjs'), timeout: live ? 300_000 : 90_000,
      mock: live ? null : { turns: steps }, useDecisions: Boolean(companion),
      env: {
        ...(live && { DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY }),
        ...(companion && { EVAL_WITH_DECISIONS: '1' }),
        ...(name === 'choice' && { EVAL_SELECTION: layers[1] }),
        ...(name === 'direction' && { EVAL_SELECTION: paths[1] }),
      },
      patches: companion ? [{ insert: [{ id: 'eval-companion', name: resolve(companion) }] }] : [],
    })
    if (!live) {
      assert.ok(requests.some(r => JSON.stringify(r.system).includes('心流共学心法')))
      assert.ok(requests.every(r => r.model === 'deepseek-flash'), 'Expected deepseek-flash in all requests')
    }
    const turns = JSON.parse(readFileSync(join(work, 'turns.json'), 'utf8'))
    assert.equal(turns.length, steps.length)
    console.log(JSON.stringify({ model: live ? 'deepseek-flash' : 'mock', decisions: Boolean(companion), ...verify(cwd, name, turns) }))
  } catch (error) {
    console.error('Flow failed', name, live ? 'Check model access, tools and scenario requirements.' : error)
    process.exitCode = 1
  } finally { rmSync(work, { recursive: true, force: true }) }
}
