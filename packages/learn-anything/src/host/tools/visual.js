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
  if (visual.kind === 'simulate') return `${visual.scope}（${visual.states.length} 个状态，${visual.transitions.length} 条转移）`
  const subjects = visual.mode === 'concepts'
    ? `${visual.left} / ${visual.right}（${RELATION_LABELS[visual.relation]}）`
    : visual.columns.map(c => c.label).join(' / ')
  return visual.takeaway ? `${subjects} · ${visual.takeaway}` : subjects
}

export const learnVisual = {
  name: 'learn_visual',
  description: 'Show an inline interactive simulation or comparison. Simulate needs scope, initial state id, inputs, states and conditional transitions. Compare concepts with features and classified examples, or compare 2–4 columns side_by_side with one cell per column. Plain data only.',
  readOnly: true,
  isConcurrencySafe: true,
  parameters: {
    kind: { ...required, enum: ['simulate', 'compare'] },
    title: required,
    scope: string,
    initial: string,
    highlightDiff: { type: 'boolean' },
    inputs: rows({
      id: required, label: required, type: { ...required, enum: ['number', 'toggle'] },
      min: number, max: number, step: number, initial: value,
    }),
    states: rows({ id: required, label: required, output: required }),
    transitions: rows({
      from: required, to: required, label: required,
      when: { ...rows({ input: required, op: { ...required, enum: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] }, value }), required: true },
    }),
    mode: { ...string, enum: ['concepts', 'side_by_side'] },
    left: string, right: string,
    relation: { ...string, enum: CONCEPT_RELATIONS },
    features: rows({ feature: required, left: required, right: required }),
    examples: rows({ input: required, left: membership, right: membership, reason: required }),
    columns: rows({ id: required, label: required, excerpt: string }),
    dimensions: rows({ label: required, cells: { type: 'array', required: true, items: string } }),
    takeaway: string,
  },
  async execute(args, { cwd, now, decisionsActive }) {
    const visual = validateVisual(args)
    const text = `心智画布 · ${visual.title.replace(/[\r\n]+/g, ' ')}\n${summary(visual)}`
    return { text, visual, stats: await computeLearnStats(cwd, now(), { decisionsActive }) }
  },
}
