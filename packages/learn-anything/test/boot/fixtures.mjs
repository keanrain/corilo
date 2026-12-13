// These are inputs to real DSH tools. Both suites read results back from the
// session and the learner database, including data invisible to the model.
export const map = {
  action: 'save', goal: 'SQL lab', domain: 'procedural',
  chapters: [{ title: 'Aggregation', kps: [
    { id: 'count', title: 'Counting visitors' },
    { id: 'empty', title: 'Empty tables' },
  ] }],
}

export const resume = {
  kpId: 'count', headline: 'Two visitors and three orders',
  lastAccomplished: 'Counted the rows', nextStep: 'Try the empty table',
  openQuestion: 'Which rows have an ID?', artifacts: ['playground/orders.sql'],
}

export const simulate = {
  kind: 'simulate', title: 'Filter guests', scope: 'One registered user and two guests',
  initial: 'all', highlightDiff: true,
  inputs: [{ id: 'exclude', type: 'toggle', label: 'Require user ID', initial: false }],
  states: [
    { id: 'all', label: 'All orders', output: '3 rows remain' },
    { id: 'filtered', label: 'Non-null only', output: '1 row remains' },
  ],
  transitions: [{
    from: 'all', to: 'filtered', label: 'Apply filter',
    when: [{ input: 'exclude', op: 'eq', value: true }],
  }],
}

export function compare(count) {
  const expressions = ['COUNT(*)', 'COUNT(user_id)', 'COUNT(DISTINCT user_id)', 'SUM(price)'].slice(0, count)
  return {
    kind: 'compare', mode: 'side_by_side', title: 'Compare ' + count + ' aggregates',
    columns: expressions.map((label, i) => ({ id: 'col' + i, label, excerpt: 'SELECT ' + label + ' FROM orders' })),
    dimensions: [{ label: 'Empty table', cells: ['0', '0', '0', 'NULL'].slice(0, count) }],
    takeaway: 'Check which values the aggregate receives.',
  }
}
