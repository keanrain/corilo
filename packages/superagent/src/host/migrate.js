// Offline only. A preview opens the source read-only. Applying writes a new file.
import { closeSync, linkSync, lstatSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { columns, required, schema } from './schema.js';

const minimum = {
  meta: ['key', 'value'],
  tasks: ['id', 'title', 'brief', 'cwd', 'status', 'worker_session_id', 'created_at', 'updated_at'],
  reports: ['id', 'task_id', 'kind', 'summary', 'created_at'],
  effects: ['id', 'kind', 'payload_json', 'status', 'next_at', 'created_at', 'updated_at'],
};

function copy(source, target, tables) {
  const temp = mkdtempSync(join(dirname(target), '.superagent-import-'));
  const staged = join(temp, 'superagent.db');
  try {
    closeSync(openSync(staged, 'wx', 0o600));
    const db = new DatabaseSync(staged);
    try {
      db.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE;');
      db.exec(schema);
      for (const [table, names] of tables) {
        // Names come from the current schema allowlist below.
        const fields = names.join(',');
        const rows = source.prepare(`SELECT ${fields} FROM ${table}`);
        rows.setReadBigInts(true);
        const insert = db.prepare(`INSERT INTO ${table} (${fields}) VALUES (${names.map(() => '?').join(',')})`);
        for (const row of rows.iterate()) insert.run(...names.map(name => row[name]));
      }
      db.exec('COMMIT');
      if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Output integrity check failed');
    } finally { db.close(); }
    linkSync(staged, target);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

export function migrate(sourcePath, target) {
  const stat = lstatSync(sourcePath);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected an ordinary source database');
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    source.exec('PRAGMA trusted_schema = OFF; BEGIN');
    const tables = new Map();
    for (const { name, type } of source.prepare("SELECT name,type FROM sqlite_schema WHERE type <> 'index' AND name NOT LIKE 'sqlite_%'").all()) {
      if (type !== 'table' || !Object.hasOwn(required, name)) throw new Error('Unknown source schema');
      const fields = columns(source, name);
      if (fields.some(field => !required[name].includes(field))) throw new Error('Unknown source columns');
      tables.set(name, fields);
    }
    for (const [name, fields] of Object.entries(minimum)) {
      if (fields.some(field => !tables.get(name)?.includes(field))) throw new Error('Incomplete source schema');
    }
    const ordered = Object.keys(required).filter(name => tables.has(name)).map(name => [name, tables.get(name)]);
    const counts = Object.fromEntries(ordered.map(([name]) => [name, source.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n]));
    if (target) copy(source, target, ordered);
    return { applied: Boolean(target), counts };
  } finally { source.close(); }
}

if (import.meta.main) {
  const [source, flag, target, ...extra] = process.argv.slice(2);
  if (!source || (flag !== undefined && (flag !== '--apply' || !target)) || extra.length) {
    throw new Error('Usage: node src/host/migrate.js SOURCE [--apply NEW_FILE]');
  }
  console.log(JSON.stringify(migrate(source, target)));
}
