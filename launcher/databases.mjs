// Inspect disposable copies, including the WAL. Even read-only SQLite opens can
// create a shared memory file. Preview must leave the original directory intact.
import { DatabaseSync } from 'node:sqlite';
import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { scheduleSchema } from '../plugins/todos/schedule-schema.mjs';
import { checkSchema } from '../packages/superagent/src/host/schema.js';
import { inspectSqlite } from '../packages/learn-anything/src/host/sqlite-store.js';
import { checkTopicSchema } from '../packages/learn-anything/src/host/topic-schema.js';
import { recordRoot } from '../packages/learn-anything/src/host/instance.js';
import { inside, directory } from './instance.mjs';
import { stat } from './snapshot.mjs';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const entries = async dir => (await stat(dir)) ? readdir(await directory(dir, { existing: true })) : [];

async function database(file, check) {
  await directory(dirname(file));
  const present = await stat(file);
  const tmp = await mkdtemp(join(tmpdir(), 'corilo-inspect-'));
  try {
    const target = join(tmp, 'check.sqlite');
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const info = await stat(file + suffix);
      if (!info) continue;
      if (!present || !info.isFile() || info.nlink !== 1 || suffix === '-journal') {
        throw new Error('Unsafe SQLite file, orphan sidecar or incomplete transaction');
      }
      if (suffix !== '-shm') await copyFile(file + suffix, target + suffix);
    }
    if (!present) return null;
    const db = new DatabaseSync(target, { readOnly: true });
    try {
      db.exec('PRAGMA trusted_schema = OFF');
      if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
          db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Database integrity check failed');
      return check(db, target);
    } finally { db.close(); }
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

function planner(db) {
  const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all().map(row => row.sql);
  if (db.prepare('PRAGMA user_version').get().user_version !== 3 ||
      db.prepare('PRAGMA application_id').get().application_id !== 0x434f5444 ||
      sql.sort().join('\n') !== [...scheduleSchema].sort().join('\n') ||
      !uuid.test(db.prepare('SELECT identity FROM metadata WHERE id=1').get()?.identity)) {
    throw new Error('Expected an existing Planner v3 database. Keep older versions with their original plugin.');
  }
  return true;
}

function registry(db) {
  checkTopicSchema(db);
  return db.prepare('SELECT id, cwd FROM topics ORDER BY id').all();
}

export function stores(paths, source) {
  const root = paths.instance;
  const sa = source || (paths.unified ? paths.superagent : join(root, 'superagent'));
  return {
    notes: paths.notes,
    todos: join(paths.todos, 'todos.sqlite'),
    superagent: join(sa, !source && paths.unified ? 'superagent.sqlite' : 'superagent.db'),
    memory: join(!source && paths.unified ? paths.assistant : sa, 'memory.md'),
    registry: join(paths.unified ? paths.records : paths.learning, 'topics.sqlite'),
    workspaces: paths.learning,
    runtime: join(root, 'runtime'),
  };
}

export async function status(paths, source) {
  const storesByName = {};
  for (const [name, file] of Object.entries(stores(paths, source))) {
    const info = await stat(file);
    if (info && (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1)))) {
      throw new Error('Unsafe instance store');
    }
    storesByName[name] = { path: file, present: !!info };
  }
  return { layout: paths.unified ? 'unified' : 'legacy', stores: storesByName };
}

async function checkLearner(root) {
  const names = await entries(root);
  if (names.some(n => ['.initialization.json', '.migration.lock'].includes(n))) throw new Error('Recover the interrupted learner operation first');
  const marker = join(root, '.backend.json');
  const meta = await stat(marker);
  const identity = await database(join(root, 'learner.sqlite'), (_, file) => inspectSqlite(file).instanceId);
  if (identity) {
    if (!meta?.isFile() || meta.nlink !== 1 || meta.size > 4096) throw new Error('Missing or unsafe learner identity');
    const value = JSON.parse(await readFile(marker, 'utf8'));
    if (value.backend !== 'sqlite' || value.version !== 1 || identity !== value.instanceId) throw new Error('Learner identity mismatch');
  } else if (meta || names.some(n => /^(course|reviews|reminder)\.json$|^(verifications|diagnoses)\.jsonl$|^kp$/.test(n))) {
    throw new Error('Missing learner database or unmigrated JSON workspace. Recover or migrate it first.');
  }
  return !!identity;
}

export async function checkStores(paths, { source, original = paths.instance, migrating = false } = {}) {
  const files = stores(paths, source);
  const result = await status(paths, source);
  if ((await entries(paths.todos)).some(name => !/^todos\.sqlite(?:-wal|-shm)?$/.test(name))) throw new Error('Unexpected files in Todos data directory');
  await database(files.todos, planner);
  const memory = await database(files.superagent, db => {
    checkSchema(db);
    return db.prepare("SELECT value FROM meta WHERE key='memory_path'").get()?.value || '';
  });
  if (memory) {
    if (migrating && inside(join(original, 'superagent'), resolve(memory))) {
      throw new Error('Custom memory path would move during migration. Configure a stable path first.');
    }
    if (!inside(original, resolve(memory))) throw new Error('External SuperAgent memory is outside the instance. Include it in a separate backup and configure an instance-local path first.');
    const local = join(paths.instance, resolve(memory).slice(original.length));
    await directory(dirname(local));
    const info = await stat(local);
    if (info && (!info.isFile() || info.nlink !== 1)) throw new Error('Unsafe memory file');
    result.stores.memory = { path: memory, present: !!info };
  }
  const topics = await database(files.registry, registry) ?? [];
  const managed = [];
  let initialized = 0;
  for (const { id, cwd } of topics) {
    if (!uuid.test(id)) throw new Error('Invalid topic identifier');
    if (cwd === join(original, 'notes')) continue;
    if (cwd !== join(original, 'learning', id)) throw new Error('External or misplaced learning workspace. Preserve it separately before proceeding.');
    const workspace = await directory(join(paths.learning, id), { existing: true });
    const root = recordRoot(workspace, paths.unified ? { workspaces: paths.learning, records: paths.records } : null);
    if (migrating && memory && inside(root, resolve(memory)) && !inside(join(root, 'materials'), resolve(memory))) {
      throw new Error('Custom memory path overlaps learning records. Configure a stable path first.');
    }
    if (await checkLearner(root)) initialized++;
    managed.push(id);
  }
  if (await stat(join(paths.notes, '.learn'))) await checkLearner(join(paths.notes, '.learn'));
  if ((await entries(paths.learning)).some(id => uuid.test(id) && !managed.includes(id)) ||
      (await entries(join(paths.records, 'topics'))).some(id => !managed.includes(id)) ||
      (paths.unified && await stat(join(paths.learning, 'topics.sqlite')))) {
    throw new Error('Unregistered or conflicting learning records');
  }
  if (paths.unified) {
    for (const dir of [join(paths.instance, 'superagent'), paths.assistant, paths.superagent]) {
      await directory(dir);
      if (await stat(join(dir, 'superagent.db'))) throw new Error('Conflicting old and unified stores');
    }
  }
  return { ...result, topics: topics.length, initialized, managed };
}
