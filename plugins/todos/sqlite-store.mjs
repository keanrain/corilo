import path from 'node:path';
import * as fs from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

const APPLICATION = 0x434f5444;
const DB_FILES = new Set(['todos.sqlite', 'todos.sqlite-wal', 'todos.sqlite-shm']);
export const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export const fail = (status, message) => Object.assign(new Error(message), { status });
const overlap = (a, b) => a === b || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep);
export const checkSignal = signal => signal?.throwIfAborted();

async function directory(input, create = false) {
  if (typeof input !== 'string' || !path.isAbsolute(input) || input.includes('\0')) throw fail(400, '待办目录需为绝对路径');
  const root = path.resolve(input);
  if (root === path.parse(root).root) throw fail(400, '不能使用文件系统根目录保存待办');
  let current = path.parse(root).root;
  for (const part of root.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    let stat = await fs.lstat(current).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!stat && create) { await fs.mkdir(current, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; }); stat = await fs.lstat(current); }
    if (!stat) continue;
    if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(current) !== current) throw fail(400, '待办目录不支持链接或非目录路径');
  }
  return root;
}
async function files(root) {
  await directory(root);
  for (const name of await fs.readdir(root)) {
    if (!DB_FILES.has(name)) throw fail(400, '待办目录含有其他文件，请使用独立目录');
    const stat = await fs.lstat(path.join(root, name));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw fail(400, '待办数据库不支持链接或特殊文件');
  }
}
function validateDatabase(db, definition, format) {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  const app = db.prepare('PRAGMA application_id').get().application_id;
  if (app === APPLICATION && format === 3 && (version === 1 || version === 2)) {
    const previous = version === 1 ? '0.12.0' : '0.10.1';
    throw fail(400, `检测到 v${version} 待办库。请保留原目录并使用 Todos ${previous} 打开，首次使用 Planner v3 请另选空目录。`);
  }
  const actual = db.prepare("SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY sql").all().map(row => row.sql).sort().join('\n');
  const recognized = actual === [...definition].sort().join("\n");
  if (version !== format || app !== APPLICATION || !recognized) throw fail(400, '待办数据库格式未知，请保留原文件并使用兼容版本');
  const metadata = db.prepare('SELECT id, identity FROM metadata').all();
  if (metadata.length !== 1 || metadata[0].id !== 1 || !uuid(metadata[0].identity)) throw fail(400, '待办数据库身份无效');
  if (db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok') throw fail(400, '待办数据库校验失败，请保留原文件');
  return metadata[0].identity;
}
export function sqliteFailure(error) {
  if (error.status || error.name === 'AbortError') return error;
  return fail(503, '待办数据库暂不可用，请核对后重试');
}

// SQLite provides persistence, locking and atomic transactions. This is a local
// personal database, not a sandbox for default shell tools or external writers.
export class SQLiteStore {
  static async openDatabase(input, { notesRoot, schemaDefinition, format }) {
    let db;
    try {
      const root = await directory(input);
      if (notesRoot !== undefined) {
        const notes = await directory(notesRoot);
        if (overlap(root, notes) || overlap(notes, root)) throw fail(400, '待办数据库与笔记目录必须分开且不能互相包含');
      }
      await directory(root, true);
      await files(root);
      const filename = path.join(root, 'todos.sqlite');
      const exists = await fs.lstat(filename).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
      if (exists) {
        const inspect = new DatabaseSync(filename, { readOnly: true, enableDoubleQuotedStringLiterals: false });
        try { validateDatabase(inspect, schemaDefinition, format); } finally { inspect.close(); }
      } else {
        // Exclusive creation prevents accidentally adopting a concurrent creator
        // or truncating a pre-existing, unrecognised database.
        if ((await fs.readdir(root)).length) throw fail(400, '待办目录缺少主数据库，请保留现有文件');
        const handle = await fs.open(filename, 'wx', 0o600);
        await handle.close();
      }
      db = new DatabaseSync(filename, { enableDoubleQuotedStringLiterals: false });
      db.exec('PRAGMA busy_timeout=2000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      if (!exists) {
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const statement of schemaDefinition) db.exec(statement);
          db.prepare('INSERT INTO metadata VALUES (1, ?)').run(randomUUID());
          db.exec(`PRAGMA user_version=${format}; PRAGMA application_id=${APPLICATION}; COMMIT;`);
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      }
      const identity = validateDatabase(db, schemaDefinition, format);
      await files(root);
      const stat = await fs.lstat(filename);
      return new this(root, db, identity, { dev: stat.dev, ino: stat.ino });
    } catch (error) { db?.close(); throw sqliteFailure(error); }
  }
  constructor(root, db, identity, fileIdentity) { this.root = root; this.db = db; this.identity = identity; this.fileIdentity = fileIdentity; }
  close() { this.db?.close(); this.db = null; }
  async check() {
    if (!this.db) throw fail(503, '待办数据库已关闭');
    await files(this.root);
    const stat = await fs.lstat(path.join(this.root, 'todos.sqlite'));
    if (stat.dev !== this.fileIdentity.dev || stat.ino !== this.fileIdentity.ino || this.db.prepare('SELECT identity FROM metadata WHERE id=1').get()?.identity !== this.identity) throw fail(503, '待办数据库已改变，请重新加载服务');
  }
  transaction(operation, signal) {
    checkSignal(signal);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      checkSignal(signal);
      const result = operation();
      checkSignal(signal);
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
