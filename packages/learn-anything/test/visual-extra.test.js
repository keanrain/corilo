import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { learnVisual } from '../src/host/tools.js'
import { validateVisual } from '../src/host/visual.js'

const recall = {
  kind: 'recall', title: 'Single column count', front: 'Which rows count?',
  back: 'Rows with a non-null entry.', example: 'Three rows, one value, two NULLs.',
}

test('local recall keeps answers out of the summary and does not create a learner store', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'corilo-recall-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const result = await learnVisual.execute(recall, { cwd, now: () => new Date() })
  assert.deepEqual(result.visual, recall)
  assert.equal(learnVisual.readOnly, true)
  for (const text of [recall.back, recall.example]) assert.ok(!result.text.includes(text))
  assert.deepEqual(readdirSync(cwd), [])
})

test('recall only accepts bounded plain text and has no scoring or execution channel', () => {
  const { example, ...minimal } = recall
  assert.deepEqual(validateVisual(minimal), minimal)
  for (const patch of [
    { front: ' ' }, { front: 'a'.repeat(601) }, { back: null }, { back: 'a'.repeat(1601) },
    { example: 'a'.repeat(801) }, { example: { html: '<strong>' } }, { rating: 'good' },
    { script: 'run' }, { mode: 'side_by_side' }, { predict: true },
  ]) assert.throws(() => validateVisual({ ...recall, ...patch }), /Invalid visual/)
})

test('only classified concept examples support prediction before reveal', () => {
  const sets = {
    kind: 'compare', title: 'Compare orders', mode: 'concepts', left: 'Guest orders',
    right: 'Orders', relation: 'subset', features: [{ feature: 'Scope', left: 'Some', right: 'All' }],
    examples: [
      { input: 'Guest', left: true, right: true, reason: 'Still an order' },
      { input: 'Account', left: false, right: true, reason: 'Known customer' },
    ],
  }
  for (const predict of [true, false]) {
    assert.deepEqual(validateVisual({ ...sets, predict }), { ...sets, predict })
  }
  assert.throws(() => validateVisual({ ...sets, predict: 'true' }), /boolean/)
  assert.throws(() => validateVisual({ kind: 'compare', title: 'Two', mode: 'side_by_side', predict: true }), /predict/)
})

test('learnVisual.execute tolerates takeaway string and empty declared fields on simulate without allowing unknown keys', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'corilo-sim-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const simulate = {
    kind: 'simulate',
    title: 'Counter state',
    scope: 'Toggle switches between off and on',
    initial: 'off',
    inputs: [{ id: 'power', label: 'Power', type: 'toggle', initial: false }],
    states: [
      { id: 'off', label: 'Off', output: '0' },
      { id: 'on', label: 'On', output: '1' },
    ],
    transitions: [
      { from: 'off', to: 'on', label: 'Turn on', when: [{ input: 'power', op: 'eq', value: true }] },
    ],
  }
  const result = await learnVisual.execute({ ...simulate, takeaway: 'summary', mode: '', predict: null }, { cwd, now: () => new Date() })
  assert.deepEqual(result.visual, simulate)
  assert.equal('takeaway' in result.visual, false)
  assert.equal('mode' in result.visual, false)
  await assert.rejects(
    learnVisual.execute({ ...simulate, takeaway: 'summary', script: 'run()' }, { cwd, now: () => new Date() }),
    /Invalid visual.*script/,
  )
  await assert.rejects(
    learnVisual.execute({ ...recall, mode: 'side_by_side' }, { cwd, now: () => new Date() }),
    /Invalid visual/,
  )
  await assert.rejects(
    learnVisual.execute({ ...recall, predict: true }, { cwd, now: () => new Date() }),
    /Invalid visual/,
  )
})
