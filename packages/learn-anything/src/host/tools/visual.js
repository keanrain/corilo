import { computeLearnStats } from '../model.js'
import { CONCEPT_RELATIONS, RELATION_LABELS, validateVisual } from '../visual.js'

const string = { type: 'string' }
const number = { type: 'number' }
const required = { ...string, required: true }
const membership = { type: 'boolean', required: true }
const value = { oneOf: [number, { type: 'boolean' }], required: true }
const rows = (properties) => ({
  type: 'array', items: { type: 'object', additionalProperties: false, properties },
})

function summary(visual) {
  if (visual.kind === 'recall') return '已展示回忆卡，翻面和自评仅在卡片内进行。'
  if (visual.kind === 'simulate') return `${visual.scope}（${visual.states.length} 个状态，${visual.transitions.length} 条转移）`
  const subjects = visual.mode === 'concepts'
    ? `${visual.left} / ${visual.right}（${RELATION_LABELS[visual.relation]}）`
    : visual.columns.map(c => c.label).join(' / ')
  return visual.takeaway ? `${subjects} · ${visual.takeaway}` : subjects
}

function sanitizeVisualArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args
  const dropped = Object.keys(args).filter((field) => {
    if (!Object.hasOwn(learnVisual.parameters, field) || field === 'kind' || field === 'title' || (field === 'mode' && args.kind === 'compare')) return false
    const desc = Object.getOwnPropertyDescriptor(args, field)
    if (!desc || !Object.hasOwn(desc, 'value')) return false
    const val = desc.value
    return val === undefined || val === null || val === ''
      || (field === 'takeaway' && (args.kind === 'simulate' || args.kind === 'recall') && typeof val === 'string')
  })
  if (!dropped.length) return args
  const out = { ...args }
  for (const field of dropped) delete out[field]
  return out
}

export const learnVisual = {
  name: 'learn_visual',
  description: 'Show a plain-data teaching aid. Each kind rejects fields belonging to other kinds. Simulate requires scope, initial, inputs, states and transitions (do NOT pass takeaway). Compare needs mode ("concepts" with features and examples, optionally predict=true; or "side_by_side" with 2–4 columns and one cell per column) and optionally accepts takeaway. Recall uses title, front, back and optional example (keep the answer off title and front). Interaction is local and cannot verify learning.',
  readOnly: true,
  isConcurrencySafe: true,
  parameters: {
    kind: { ...required, enum: ['simulate', 'compare', 'recall'] },
    title: required,
    front: { ...string, description: 'Required for recall only: prompt side.' },
    back: { ...string, description: 'Required for recall only: answer side.' },
    example: { ...string, description: 'Optional for recall only.' },
    scope: { ...string, description: 'Required for simulate only (1–600 chars): scenario/scope being simulated. Omit for compare/recall.' },
    initial: { ...string, description: 'Required for simulate only: initial state id.' },
    highlightDiff: { type: 'boolean', description: 'Optional boolean for simulate only.' },
    inputs: { ...rows({
      id: required, label: required, type: { ...required, enum: ['number', 'toggle'] },
      min: number, max: number, step: number, initial: value,
    }), description: 'Required for simulate only.' },
    states: { ...rows({ id: required, label: required, output: required }), description: 'Required for simulate only.' },
    transitions: { ...rows({
      from: required, to: required, label: required,
      when: { ...rows({ input: required, op: { ...required, enum: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] }, value }), required: true },
    }), description: 'Required for simulate only.' },
    mode: { ...string, enum: ['concepts', 'side_by_side'], description: 'Required for compare only (concepts or side_by_side).' },
    predict: { type: 'boolean', description: 'Optional for compare(mode="concepts") only.' },
    left: { ...string, description: 'Required for compare(mode="concepts") only.' },
    right: { ...string, description: 'Required for compare(mode="concepts") only.' },
    relation: { ...string, enum: CONCEPT_RELATIONS, description: 'Required for compare(mode="concepts") only.' },
    features: { ...rows({ feature: required, left: required, right: required }), description: 'Required for compare(mode="concepts") only.' },
    examples: { ...rows({ input: required, left: membership, right: membership, reason: required }), description: 'Required for compare(mode="concepts") only.' },
    columns: { ...rows({ id: required, label: required, excerpt: string }), description: 'Required for compare(mode="side_by_side") only (2–4 columns).' },
    dimensions: { ...rows({ label: required, cells: { type: 'array', required: true, items: string } }), description: 'Required for compare(mode="side_by_side") only.' },
    takeaway: { ...string, description: 'Optional summary for compare only; do NOT pass for simulate or recall.' },
  },
  async execute(args, { cwd, now, decisionsActive }) {
    const visual = validateVisual(sanitizeVisualArgs(args))
    const text = `心智画布 · ${visual.title.replace(/[\r\n]+/g, ' ')}\n${summary(visual)}`
    return { text, visual, stats: await computeLearnStats(cwd, now(), { decisionsActive }) }
  },
}
