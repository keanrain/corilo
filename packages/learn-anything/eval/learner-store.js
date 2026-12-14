// Evaluation follows the same SQLite identity and migration checks as the plugin.
import { detectBackend, paths } from '../src/host/store.js'
import { readSqliteSnapshot } from '../src/host/sqlite-store.js'

function selectedSnapshot(cwd) {
  if (detectBackend(cwd) === 'empty') return null
  return readSqliteSnapshot(paths(cwd).database).snapshot
}
export function learnerDocument(cwd, key, fallback = null) {
  return selectedSnapshot(cwd)?.documents[key] ?? fallback
}
export function learnerEvents(cwd, kind) {
  if (!['verifications', 'diagnoses'].includes(kind)) throw new Error('Unknown learner event collection')
  return selectedSnapshot(cwd)?.[kind] ?? []
}
