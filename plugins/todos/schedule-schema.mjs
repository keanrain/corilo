export const scheduleSchema = [
  `CREATE TABLE metadata (id INTEGER PRIMARY KEY CHECK(id = 1), identity TEXT NOT NULL) STRICT`,
  `CREATE TABLE lists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','done')),
    priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('normal','high','urgent')),
    list_id TEXT REFERENCES lists(id) ON DELETE SET NULL,
    start_at TEXT,
    end_at TEXT,
    all_day INTEGER NOT NULL DEFAULT 1 CHECK(all_day IN (0,1)),
    reminder_at TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    deleted_at TEXT
  ) STRICT`,
  `CREATE TABLE reminders (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    due_at TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','delivered','cancelled')),
    snapshot TEXT NOT NULL CHECK(json_valid(snapshot))
  ) STRICT`,
  `CREATE TABLE notifications (
    id TEXT PRIMARY KEY REFERENCES reminders(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    read_at TEXT,
    claimed_at TEXT,
    missed INTEGER NOT NULL CHECK(missed IN (0,1)),
    snapshot TEXT NOT NULL CHECK(json_valid(snapshot))
  ) STRICT`,
  `CREATE INDEX tasks_active_status ON tasks(deleted_at, status)`,
  `CREATE INDEX tasks_list_id ON tasks(list_id)`,
  `CREATE INDEX tasks_start_at ON tasks(start_at)`,
  `CREATE INDEX reminders_due ON reminders(state, due_at)`,
  `CREATE INDEX reminders_owner ON reminders(owner_id, state)`,
];
