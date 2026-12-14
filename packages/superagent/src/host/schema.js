import { DatabaseSync } from 'node:sqlite';

export const schema = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  cwd TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'worker',
  parent_task_id TEXT,
  review_enabled INTEGER NOT NULL DEFAULT 0,
  review_status TEXT NOT NULL DEFAULT '',
  worker_session_id TEXT,
  provider TEXT,
  model TEXT,
  dedupe_key TEXT,
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  isolate_worktree INTEGER NOT NULL DEFAULT 0,
  worktree_path TEXT,
  worktree_branch TEXT,
  worktree_merged INTEGER NOT NULL DEFAULT 0,
  worktree_cleaned INTEGER NOT NULL DEFAULT 0,
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  decision_options_json TEXT NOT NULL DEFAULT '[]',
  idle_nudges INTEGER NOT NULL DEFAULT 0,
  transient_retries INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  turns INTEGER NOT NULL DEFAULT 0,
  steps INTEGER NOT NULL DEFAULT 0,
  last_summary TEXT NOT NULL DEFAULT '',
  human_action TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE INDEX idx_tasks_status_updated ON tasks(status, updated_at DESC);
CREATE UNIQUE INDEX idx_tasks_worker_session ON tasks(worker_session_id) WHERE worker_session_id IS NOT NULL;

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  human_action TEXT NOT NULL DEFAULT '',
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  decision_options_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE INDEX idx_reports_task_created ON reports(task_id, created_at ASC);

CREATE TABLE effects (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  task_id TEXT,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_effects_pending ON effects(status, next_at ASC, created_at ASC);

CREATE TABLE usage_daily (
  day TEXT PRIMARY KEY,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  turns INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
`;

export function columns(db, table) {
  return db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name);
}

// Derive the required fields from the creation SQL. Column order may differ
// in databases previously upgraded by an earlier installation.
function expectedColumns() {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(schema);
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
    return Object.fromEntries(tables.map(({ name }) => [name, columns(db, name)]));
  } finally { db.close(); }
}

export const required = expectedColumns();

export function checkSchema(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name));
  for (const [table, names] of Object.entries(required)) {
    const fields = new Set(columns(db, table));
    if (!tables.has(table) || names.some(name => !fields.has(name))) {
      throw new Error('Unsupported SuperAgent database. Preserve the original and use the offline migration command for an older schema.');
    }
  }
}
