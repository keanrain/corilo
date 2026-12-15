/** Shared by the tool and client. Only plain data, bounded lists and fixed comparisons. */
export const CONCEPT_RELATIONS = Object.freeze(['equal', 'subset', 'superset', 'overlap', 'disjoint'])
export const RELATION_LABELS = Object.freeze({ equal: '相等', subset: 'A 包含于 B', superset: 'A 包含 B', overlap: '相交', disjoint: '互斥' })

const comparisons = {
  eq: (a, b) => a === b, ne: (a, b) => a !== b,
  lt: (a, b) => a < b, lte: (a, b) => a <= b, gt: (a, b) => a > b, gte: (a, b) => a >= b,
}
function fail(reason) { throw new Error(`Invalid visual: ${reason}`) }
function fields(row, name, allowed) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || ![null, Object.prototype].includes(Object.getPrototypeOf(row))) fail(`${name} must be an object`)
  for (const key of Object.keys(row)) {
    if (!allowed.includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(row, key), 'value')) fail(`unexpected ${name} field: ${key}`)
  }
}
function text(value, name, max = 600) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(`${name} must have 1–${max} characters`)
  return value
}
function id(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(value) || ['constructor', 'prototype', '__proto__'].includes(value)) fail('unsafe id')
  return value
}
function list(items, name, min, max) {
  if (!Array.isArray(items) || items.length < min || items.length > max || Object.keys(items).length !== items.length) fail(`${name} must have ${min}–${max} items`)
  return items
}
function uniqueIds(rows, name) {
  const ids = new Set(rows.map(row => row.id))
  if (ids.size !== rows.length) fail(`duplicate ${name} id`)
  return ids
}

function simulation(value, title) {
  fields(value, 'simulate', ['kind', 'title', 'scope', 'initial', 'highlightDiff', 'inputs', 'states', 'transitions'])
  const { scope, initial, highlightDiff } = value
  if (highlightDiff !== undefined && typeof highlightDiff !== 'boolean') fail('highlightDiff must be a boolean')
  const inputs = list(value.inputs, 'inputs', 1, 8).map(input => {
    fields(input, 'input', ['id', 'label', 'type', 'initial', ...(input?.type === 'number' ? ['min', 'max', 'step'] : [])])
    const result = { id: id(input.id), label: text(input.label, 'input label', 120), type: input.type, initial: input.initial }
    if (input.type === 'toggle') {
      if (typeof input.initial !== 'boolean') fail('toggle initial')
      return result
    }
    if (input.type !== 'number') fail('input type')
    const { min, max, step = 1, initial } = input
    if (![min, max, step, initial].every(Number.isFinite) || min >= max || step <= 0 || initial < min || initial > max || (max - min) / step > 10000) fail('number range or step')
    return { ...result, min, max, step }
  })
  uniqueIds(inputs, 'input')
  const states = list(value.states, 'states', 1, 16).map(state => {
    fields(state, 'state', ['id', 'label', 'output'])
    return { id: id(state.id), label: text(state.label, 'state label', 120), output: text(state.output, 'state output') }
  })
  const stateIds = uniqueIds(states, 'state')
  if (!stateIds.has(initial)) fail('unknown initial state')
  const transitions = list(value.transitions, 'transitions', 1, 32).map(transition => {
    fields(transition, 'transition', ['from', 'to', 'label', 'when'])
    if (!stateIds.has(transition.from) || !stateIds.has(transition.to)) fail('unknown transition state')
    const when = list(transition.when, 'conditions', 1, 8).map(condition => {
      fields(condition, 'condition', ['input', 'op', 'value'])
      const input = inputs.find(item => item.id === condition.input)
      const { op, value } = condition
      if (!input || typeof op !== 'string' || !Object.hasOwn(comparisons, op)) fail('unknown condition input or operation')
      if (input.type === 'toggle' ? typeof value !== 'boolean' || !['eq', 'ne'].includes(op) : !Number.isFinite(value)) fail('invalid condition value or comparison')
      return { input: input.id, op, value }
    })
    return { from: transition.from, to: transition.to, label: text(transition.label, 'transition label', 120), when }
  })
  return { kind: 'simulate', title, scope: text(scope, 'scope'), initial, inputs, states, transitions, ...(highlightDiff === undefined ? {} : { highlightDiff }) }
}

export function demoDefaults(config) {
  return Object.fromEntries(config.inputs.map(input => [input.id, input.initial]))
}

/** Exactly one step. Multiple matching transitions leave the state unchanged. */
export function demoStep(config, state, values) {
  for (const input of config.inputs) {
    const value = values?.[input.id]
    if (input.type === 'toggle' ? typeof value !== 'boolean' : !Number.isFinite(value) || value < input.min || value > input.max) fail('input value')
  }
  if (!config.states.some(item => item.id === state)) fail('current state')
  const matches = config.transitions.filter(t => t.from === state && t.when.every(c => comparisons[c.op](values[c.input], c.value)))
  if (matches.length !== 1) return { state, status: matches.length ? 'ambiguous' : 'unchanged' }
  return { state: matches[0].to, transition: matches[0].label, status: 'advanced' }
}

function concepts(value) {
  fields(value, 'concepts', ['kind', 'mode', 'title', 'left', 'right', 'relation', 'features', 'examples', 'takeaway', 'predict'])
  const { predict } = value
  if (predict !== undefined && typeof predict !== 'boolean') fail('predict must be a boolean')
  const left = text(value.left, 'left', 120).trim(), right = text(value.right, 'right', 120).trim()
  if (left === right) fail('concept names must differ')
  const { relation } = value
  if (!CONCEPT_RELATIONS.includes(relation)) fail('unknown concept relation')
  const features = list(value.features, 'features', 1, 12).map(row => {
    fields(row, 'feature', ['feature', 'left', 'right'])
    return { feature: text(row.feature, 'feature', 4000), left: text(row.left, 'feature.left', 4000), right: text(row.right, 'feature.right', 4000) }
  })
  const examples = list(value.examples, 'examples', 2, 12).map(row => {
    fields(row, 'example', ['input', 'left', 'right', 'reason'])
    const { left, right } = row
    if (typeof left !== 'boolean' || typeof right !== 'boolean') fail('example memberships must be booleans')
    if ((relation === 'equal' && left !== right) || (relation === 'subset' && left && !right) ||
        (relation === 'superset' && right && !left) || (relation === 'disjoint' && left && right)) fail('example contradicts the set relation')
    return { input: text(row.input, 'example', 4000), left, right, reason: text(row.reason, 'reason', 4000) }
  })
  if (!examples.some(e => e.left) || !examples.some(e => e.right)) fail('examples must cover both concepts')
  return { left, right, relation, features, examples, ...(predict === undefined ? {} : { predict }) }
}

function sideBySide(value) {
  fields(value, 'side_by_side', ['kind', 'mode', 'title', 'columns', 'dimensions', 'takeaway'])
  const columns = list(value.columns, 'columns', 2, 4).map(column => {
    fields(column, 'column', ['id', 'label', 'excerpt'])
    const result = { id: id(column.id), label: text(column.label, 'column label', 120) }
    if (column.excerpt !== undefined) result.excerpt = text(column.excerpt, 'excerpt', 3000)
    return result
  })
  uniqueIds(columns, 'column')
  if (columns.reduce((n, column) => n + (column.excerpt?.length ?? 0), 0) > 8000) fail('excerpts exceed 8000 characters')
  const dimensions = list(value.dimensions, 'dimensions', 1, 8).map(row => {
    fields(row, 'dimension', ['label', 'cells'])
    const cells = list(row.cells, 'cells', columns.length, columns.length).map(cell => text(cell, 'cell'))
    return { label: text(row.label, 'dimension label', 120), cells }
  })
  return { columns, dimensions }
}

export function validateVisual(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail('expected a visual object')
  const { kind, mode } = payload
  const title = text(payload.title, 'title', 120)
  if (kind === 'simulate') return simulation(payload, title)
  if (kind === 'recall') {
    fields(payload, 'recall', ['kind', 'title', 'front', 'back', 'example'])
    const card = { kind, title, front: text(payload.front, 'front', 600), back: text(payload.back, 'back', 1600) }
    if (payload.example !== undefined) card.example = text(payload.example, 'example', 800)
    return card
  }
  if (kind !== 'compare') fail('kind must be simulate, compare or recall')
  if (mode !== 'concepts' && mode !== 'side_by_side') fail('unknown comparison mode')
  const result = { kind, mode, title, ...(mode === 'concepts' ? concepts(payload) : sideBySide(payload)) }
  if (payload.takeaway !== undefined) result.takeaway = text(payload.takeaway, 'takeaway')
  return result
}
