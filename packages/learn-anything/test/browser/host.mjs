// A browser (and optional four-plugin) host using the same mock transport as boot.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runProfile } from '../boot/profile.mjs'
import { compare, resume, simulate } from '../boot/fixtures.mjs'

const work = process.argv[2]
const all = process.argv.includes('--all-plugins')
const repo = resolve(import.meta.dirname, '../../../..')
const concepts = {
  kind: 'compare', mode: 'concepts', title: 'Orders and guest orders', relation: 'subset',
  left: 'Guest orders', right: 'Orders',
  features: [{ feature: 'Requires a guest', left: 'Yes', right: 'No' }],
  examples: [
    { input: 'Guest purchase', left: true, right: true, reason: 'Guests also place orders.' },
    { input: 'Signed-in purchase', left: false, right: true, reason: 'This order has an account.' },
  ],
}
const first = {
  plan: [
    { name: 'learn_map', input: { action: 'update', resume } },
    { name: 'learn_note', input: {
      action: 'save', kpId: 'count', intuition: 'Rows include guest orders.',
      addEntries: [
        { kind: 'aha', text: 'Save this observation.' },
        { kind: 'pitfall', text: 'A missing ID is still a row.' },
      ],
    } },
    { name: 'learn_review', input: {
      action: 'record', kpId: 'count', kind: 'guided', assistance: 'demo',
      summary: 'Tutor demonstrated the query.',
    } },
    ...[simulate, compare(2), compare(3), compare(4), concepts].map(input => ({ name: 'learn_visual', input })),
  ],
  answer: 'Visitor example ready.',
}
const review = {
  plan: [{ name: 'learn_review', input: { action: 'due' } }],
  answer: 'Review started.',
}
const recall = {
  plan: [{ name: 'learn_review', input: {
    action: 'record', kpId: 'count', kind: 'recall', recall: 'good',
    summary: 'Counted guest visits after a break.',
  } }],
  answer: 'Recall recorded.',
}
const continuation = { plan: [{ name: 'learn_map', input: { action: 'read' } }], answer: 'Resuming the visitor example.' }
const summary = {
  plan: [
    { name: 'learning_topics_list' },
    { name: 'learning_summary', input: () => ({ topic_id: readFileSync(join(work, 'topic'), 'utf8') }) },
  ],
  answer: 'Main session found SQL.',
}

await runProfile({
  work, driver: join(import.meta.dirname, 'driver.mjs'), timeout: 180_000,
  mock: { turns: all ? [first, summary] : [first, review, recall, continuation] },
  archive: process.env.LEARN_ANYTHING_ARCHIVE,
  plugins: all ? [process.env.SUPERAGENT_ARCHIVE || join(repo, 'packages/superagent')] : [],
  env: { FOUR_PLUGINS: all ? '1' : '0' },
  patches: all ? [
    { id: 'corilo-superagent', config: { root: join(work, 'assistant') } },
    { insert: [
      { id: 'corilo-notes', name: join(repo, 'plugins/notes/index.mjs'), config: { root: join(work, 'notes') } },
      { id: 'corilo-todos', name: join(repo, 'plugins/todos/index.mjs'), config: { root: join(work, 'tasks') } },
    ] },
  ] : [],
  onUrl: url => writeFileSync(join(work, 'web.url'), url, { mode: 0o600 }),
})
