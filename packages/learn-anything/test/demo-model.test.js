import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONCEPT_RELATIONS, RELATION_LABELS, validateVisual, demoDefaults, demoStep } from '../src/host/visual.js'

const thermostat = {
  kind: 'simulate', title: '温控器', scope: '固定阈值模型，未模拟热惯性', initial: 'off', highlightDiff: true,
  inputs: [{ id: 'temperature', label: '温度', type: 'number', min: 0, max: 40, step: 1, initial: 22 }],
  states: [{ id: 'off', label: '关闭', output: '不加热' }, { id: 'on', label: '开启', output: '加热中' }],
  transitions: [
    { from: 'off', to: 'on', label: '低于20度', when: [{ input: 'temperature', op: 'lt', value: 20 }] },
    { from: 'on', to: 'off', label: '达到20度', when: [{ input: 'temperature', op: 'gte', value: 20 }] },
  ],
}
const gate = {
  kind: 'simulate', title: '逻辑与门', scope: '两个开关都闭合才导通', initial: 'closed',
  inputs: [{ id: 'first', label: '开关一', type: 'toggle', initial: false }, { id: 'second', label: '开关二', type: 'toggle', initial: false }],
  states: [{ id: 'closed', label: '截止', output: '无信号' }, { id: 'open', label: '导通', output: '有信号' }],
  transitions: [{ from: 'closed', to: 'open', label: '全部闭合', when: [{ input: 'first', op: 'eq', value: true }, { input: 'second', op: 'eq', value: true }] }],
}
const shapes = {
  kind: 'compare', mode: 'concepts', title: '四边形', left: '正方形', right: '矩形', relation: 'subset',
  features: [{ feature: '边长', left: '四边相等', right: '对边相等' }],
  examples: [
    { input: '1 × 1', left: true, right: true, reason: '四边相等且四个角都是直角' },
    { input: '1 × 2', left: false, right: true, reason: '长宽不同' },
  ],
}
function columns(count) {
  return {
    kind: 'compare', mode: 'side_by_side', title: '拆开这个论证', takeaway: '找到支撑主张的证据',
    columns: Array.from({ length: count }, (_, i) => ({ id: `x${i}`, label: `段落 ${i}`, excerpt: `原文 ${i}` })),
    dimensions: [{ label: '论证', cells: Array.from({ length: count }, (_, i) => `理由 ${i}`) }],
  }
}

test('simulate normalizes defaults, validates inputs and takes exactly one step across a boundary', () => {
  const model = validateVisual(thermostat)
  assert.deepEqual(model, thermostat)
  assert.deepEqual(demoDefaults(model), { temperature: 22 })
  assert.deepEqual(demoStep(model, 'off', demoDefaults(model)), { state: 'off', status: 'unchanged' })
  assert.deepEqual(demoStep(model, 'off', { temperature: 19 }), { state: 'on', status: 'advanced', transition: '低于20度' })
  assert.equal(demoStep(model, 'on', { temperature: 20 }).state, 'off')
  assert.throws(() => demoStep(model, 'missing', { temperature: 22 }), /current state/)
  for (const temperature of [41, -1, '20', NaN, Infinity]) assert.throws(() => demoStep(model, 'off', { temperature }), /input value/)
  const sparse = structuredClone(thermostat)
  delete sparse.inputs[0].step
  assert.deepEqual(validateVisual(sparse), thermostat)
  assert.equal(validateVisual({ ...thermostat, highlightDiff: false }).highlightDiff, false)
})

test('boolean conditions combine without running code and ambiguity never picks a transition', () => {
  const model = validateVisual(gate)
  assert.deepEqual(model, gate)
  assert.equal(demoStep(model, 'closed', { first: true, second: false }).state, 'closed')
  assert.equal(demoStep(model, 'closed', { first: true, second: true }).state, 'open')
  assert.throws(() => demoStep(model, 'closed', { first: true, second: 1 }), /input value/)
  const ambiguous = validateVisual({ ...gate, transitions: [...gate.transitions, ...gate.transitions] })
  assert.deepEqual(demoStep(ambiguous, 'closed', { first: true, second: true }), { state: 'closed', status: 'ambiguous' })
})

test('simulation rejects foreign fields, prototype keys, executable operators, invalid links and excessive ranges', () => {
  const input = thermostat.inputs[0]
  const transition = thermostat.transitions[0]
  const condition = patch => ({ ...thermostat, transitions: [{ ...transition, when: [{ ...transition.when[0], ...patch }] }] })
  for (const invalid of [
    null, undefined, 'execution-waiting', [], { ...thermostat, kind: 'state-machine' },
    { ...thermostat, script: 'alert(1)' }, { ...thermostat, ...JSON.parse('{"__proto__": {"x": 1}}') },
    { ...thermostat, title: 'x'.repeat(121) }, { ...thermostat, scope: 'x'.repeat(601) },
    { ...thermostat, initial: 'missing' }, { ...thermostat, highlightDiff: 'true' },
    ...['constructor', 'prototype', '__proto__', 'x y', 'x'.repeat(41)].map(id => ({ ...thermostat, inputs: [{ ...input, id }] })),
    ...[{ max: Infinity }, { step: 0 }, { step: 0.001 }, { initial: 41 }, { min: 40 }, { initial: '22' }].map(patch => ({ ...thermostat, inputs: [{ ...input, ...patch }] })),
    { ...thermostat, inputs: [input, input] }, { ...thermostat, inputs: [] }, { ...thermostat, inputs: Array(9).fill(input) },
    { ...thermostat, states: [...thermostat.states, thermostat.states[0]] }, { ...thermostat, states: Array(17).fill(thermostat.states[0]) },
    { ...thermostat, transitions: [{ ...transition, to: 'missing' }] }, { ...thermostat, transitions: Array(33).fill(transition) },
    { ...thermostat, transitions: [{ ...transition, when: Array(9).fill(transition.when[0]) }] },
    condition({ op: 'eval' }), condition({ op: 'constructor' }), condition({ value: 'process.exit()' }),
    condition({ value: NaN }), condition({ input: 'missing' }), condition({ onclick: 'alert(1)' }),
    { ...gate, transitions: [{ ...gate.transitions[0], when: [{ input: 'first', op: 'gt', value: true }] }] },
  ]) assert.throws(() => validateVisual(invalid), /Invalid visual/)
})

test('concept examples respect the declared set relation, both concepts and field bounds', () => {
  assert.deepEqual(Object.keys(RELATION_LABELS), CONCEPT_RELATIONS)
  assert.deepEqual(validateVisual(shapes), shapes)
  const [both, right] = shapes.examples
  const left = { ...right, left: true, right: false }
  for (const [relation, examples] of Object.entries({
    equal: [both, both], superset: [both, left], disjoint: [left, right], overlap: [left, both, right],
  })) assert.equal(validateVisual({ ...shapes, relation, examples }).relation, relation)
  for (const patch of [
    { mode: 'other' }, { left: ' 矩形' }, { left: 'x'.repeat(121) }, { relation: 'unknown' },
    { relation: 'equal' }, { relation: 'superset' }, { relation: 'disjoint' },
    { examples: [both, left] }, { examples: [right, right] }, { examples: [both] },
    { examples: [both, { ...right, left: 0 }] }, { examples: Array(13).fill(both) },
    { features: [] }, { features: Array(13).fill(shapes.features[0]) }, { takeaway: ' '.repeat(5) },
  ]) assert.throws(() => validateVisual({ ...shapes, ...patch }), /Invalid visual/)
})

test('side_by_side requires 2–4 unique columns, aligned cells and bounded plain excerpts', () => {
  for (const count of [2, 3, 4]) assert.deepEqual(validateVisual(columns(count)), columns(count))
  const value = columns(3)
  const excerpts = lengths => ({ ...value, columns: value.columns.map((col, i) => ({ ...col, excerpt: 'x'.repeat(lengths[i]) })) })
  assert.doesNotThrow(() => validateVisual(excerpts([3000, 3000, 2000])))
  for (const invalid of [
    columns(1), columns(5), excerpts([3000, 3000, 2001]), excerpts([3001, 1, 1]),
    { ...value, columns: Array(3).fill(value.columns[0]) },
    { ...value, columns: value.columns.map(col => ({ ...col, id: 'constructor' })) },
    { ...value, dimensions: [] }, { ...value, dimensions: Array(9).fill(value.dimensions[0]) },
    ...[['a', 'b'], ['a', 'b', 'c', 'd'], ['a', 'b', 'z'.repeat(601)], ['a', 'b', { html: 'x' }], Array(3)]
      .map(cells => ({ ...value, dimensions: [{ label: '限制', cells }] })),
    { ...value, columns: value.columns.map(col => ({ ...col, dangerouslySetInnerHTML: { __html: '<script>' } })) },
    { ...value, takeaway: 'x'.repeat(601) },
  ]) assert.throws(() => validateVisual(invalid), /Invalid visual/)
})
