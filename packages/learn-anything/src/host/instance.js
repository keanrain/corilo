/** A managed topic has a public workspace and a separate private record directory.
 * Only the host chooses the instance. Workspace files never supply a path.
 */
import { lstatSync, mkdirSync, readFileSync, realpathSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

const marker = '.corilo-topic'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const stat = path => lstatSync(path, { throwIfNoEntry: false })

function directory(path) {
  if (!stat(path)?.isDirectory() || realpathSync(path) !== path) throw new Error('Missing or linked managed topic directory')
}

export function instanceLayout(root = process.env.CORILO_INSTANCE_ROOT) {
  if (!root) return null
  if (!isAbsolute(root) || resolve(root) === dirname(resolve(root))) throw new Error('Invalid Corilo instance root')
  root = resolve(root)
  directory(root)
  return { workspaces: join(root, 'learning'), records: join(root, 'data', 'learning') }
}

function binding(directory) {
  const file = join(directory, marker)
  const info = stat(file)
  if (!info?.isFile() || info.nlink !== 1 || info.size > 120) throw new Error('Missing or unsafe managed topic identity')
  return readFileSync(file, 'utf8')
}

export function bindTopic(layout, id) {
  if (!uuid.test(id)) throw new Error('Invalid managed topic ID')
  const workspace = join(layout.workspaces, id)
  directory(workspace)
  const local = join(workspace, '.learn')
  const records = join(layout.records, 'topics', id)
  if (!stat(local)) mkdirSync(local, { mode: 0o700 })
  directory(local)
  directory(dirname(records))
  if (!stat(records)) mkdirSync(records, { mode: 0o700 })
  directory(records)
  const pair = id + '/' + randomUUID()
  for (const target of [local, records]) writeFileSync(join(target, marker), pair, { flag: 'wx', mode: 0o600 })
}

export function recordRoot(cwd, layout = instanceLayout()) {
  const workspace = resolve(cwd)
  const local = join(workspace, '.learn')
  const id = basename(workspace)
  if (!layout || dirname(workspace) !== layout.workspaces || !uuid.test(id)) {
    if (stat(join(local, marker))) throw new Error('Managed topic requires its original Corilo instance')
    return local
  }
  const records = join(layout.records, 'topics', id)
  directory(local)
  directory(records)
  const pair = binding(local)
  if (!pair.startsWith(id + '/') || !uuid.test(pair.slice(id.length + 1)) || binding(records) !== pair) {
    throw new Error('Managed topic identity mismatch')
  }
  if (readdirSync(local).some(name => name !== marker && name !== 'materials')) {
    throw new Error('Unexpected local learner records in a managed topic. Preserve both stores for inspection.')
  }
  return records
}
