#!/usr/bin/env node
import { migrateStore, exportStore, recoverStore, importTopic } from './migrate.js'

const HELP = `Usage: corilo-learn-store <migrate|export|recover|import-topic> [options]

  migrate --workspace DIR                  Preview legacy JSON/JSONL import; writes nothing by default
    --apply                                Back up and explicitly import into .learn/learner.sqlite
  export --workspace DIR --output DIR      Export current SQLite learner records to a NEW directory
  recover --workspace DIR                  Inspect an interrupted store initialization or migration
    --apply                                Explicitly recover verified publication / abort pending import
  import-topic --from DIR --name TITLE     Preview importing a workspace .learn/ into an independent topic
    --topics-root DIR                      Optional absolute target topics root directory
    --apply                                Copy learner DB + materials and register in topics.sqlite

Stop all services using this workspace before migrate --apply, recover --apply or import-topic --apply.
Concurrent recovery applies are rejected; process exit releases the recovery lock.
Never delete or replace .learn/.recovery-lock.sqlite while a recovery is running.
Original JSON/JSONL remains unchanged. Materials are not included in learner-only migrate/export backups.
To roll back after new learning, export current SQLite state to a separate workspace;
do not delete the live database and fall back to stale retained JSON files.
`
try {
  const [action, ...options] = process.argv.slice(2)
  if (!action || action === '--help' || action === '-h') { console.log(HELP); process.exit(0) }
  let workspace, output, from, name, topicsRoot, apply = false
  for (let i = 0; i < options.length; i++) {
    const key = options[i]
    if (key === '--apply' && !apply) apply = true
    else if (key === '--workspace' && !workspace && options[i + 1] && !options[i + 1].startsWith('--')) workspace = options[++i]
    else if (key === '--output' && !output && options[i + 1] && !options[i + 1].startsWith('--')) output = options[++i]
    else if (key === '--from' && !from && options[i + 1] && !options[i + 1].startsWith('--')) from = options[++i]
    else if (key === '--name' && !name && options[i + 1] && !options[i + 1].startsWith('--')) name = options[++i]
    else if (key === '--topics-root' && !topicsRoot && options[i + 1] && !options[i + 1].startsWith('--')) topicsRoot = options[++i]
    else throw new Error('Unknown, duplicate or incomplete option; use --help')
  }
  let result
  if (action === 'import-topic') {
    if (workspace || output) throw new Error('Invalid command/options; use --help')
    if (!from || !name) throw new Error('--from and --name are required for import-topic')
    result = await importTopic({ from, name, topicsRoot, apply })
  } else {
    if (from || name || topicsRoot) throw new Error('Invalid command/options; use --help')
    if (!workspace) throw new Error('--workspace is required')
    if (!['migrate', 'export', 'recover'].includes(action) || (action !== 'export' && output) || (action === 'export' && apply)) throw new Error('Invalid command/options; use --help')
    result = action === 'migrate' ? await migrateStore(workspace, { apply }) : action === 'export' ? await exportStore(workspace, output) : await recoverStore(workspace, { apply })
  }
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(`Learner store: ${error.message}`)
  process.exitCode = 1
}
