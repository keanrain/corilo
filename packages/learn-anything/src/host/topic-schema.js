// Shared with the offline instance inspector. Check existing registries
// before setting journal mode or executing any DDL.
export const topicSchema = `
CREATE TABLE IF NOT EXISTS topics (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  cwd TEXT NOT NULL UNIQUE,
  last_session_id TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS create_requests (
  request_id TEXT PRIMARY KEY,
  name_key TEXT NOT NULL,
  topic_id TEXT NOT NULL REFERENCES topics(id)
) STRICT;
CREATE TABLE IF NOT EXISTS open_requests (
  request_id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL REFERENCES topics(id),
  mode TEXT NOT NULL,
  session_id TEXT NOT NULL,
  created INTEGER NOT NULL CHECK (created IN (0, 1)),
  complete INTEGER NOT NULL CHECK (complete IN (0, 1))
) STRICT;
`

const normalize = sql => sql.replace(/\s+/gu, ' ').trim()
const expected = topicSchema.replaceAll(' IF NOT EXISTS', '').trim().split(';').filter(Boolean).map(normalize).sort()

export function checkTopicSchema(db) {
  const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all()
  const actual = sql.map(row => normalize(row.sql || '')).sort()
  if (actual.length !== expected.length || actual.some((text, i) => text !== expected[i])) {
    throw new Error('Unrecognized learning topic registry. Preserve the original database.')
  }
}
