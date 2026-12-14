// Database schema, shared by Cloudflare D1 and local SQLite. Applied automatically on first request.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS apologies (
  id               INTEGER PRIMARY KEY,
  public_id        TEXT NOT NULL UNIQUE,
  body             TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'published', -- published | pending | hidden
  comments_enabled INTEGER NOT NULL DEFAULT 1,
  flags            TEXT NOT NULL DEFAULT '[]',
  created_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS comments (
  id           INTEGER PRIMARY KEY,
  public_id    TEXT NOT NULL UNIQUE,
  apology_id   INTEGER NOT NULL REFERENCES apologies(id) ON DELETE CASCADE,
  parent_id    INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  depth        INTEGER NOT NULL DEFAULT 0,
  body         TEXT NOT NULL,
  label        TEXT NOT NULL,
  -- approved: public | pending: held by screening | hidden: hidden by admin or reports | removed
  status       TEXT NOT NULL,
  flags        TEXT NOT NULL DEFAULT '[]',
  hidden_reason TEXT,
  author_hash  TEXT NOT NULL,   -- keyed hash of the anonymous browser token, never sent to clients
  net_hash     TEXT NOT NULL,   -- keyed hash of IP with a salt that rotates daily
  report_count INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  reviewed_at  INTEGER
);
CREATE INDEX IF NOT EXISTS comments_by_apology ON comments(apology_id, status, created_at);

-- One display label per visitor per apology, so a conversation reads clearly
-- but a visitor cannot be followed across apologies.
CREATE TABLE IF NOT EXISTS labels (
  apology_id  INTEGER NOT NULL REFERENCES apologies(id) ON DELETE CASCADE,
  author_hash TEXT NOT NULL,
  label       TEXT NOT NULL,
  PRIMARY KEY (apology_id, author_hash)
);

CREATE TABLE IF NOT EXISTS reactions (
  comment_id  INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  visitor_hash TEXT NOT NULL,
  emoji       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (comment_id, visitor_hash)
);

CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY,
  comment_id  INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  visitor_hash TEXT NOT NULL,
  reason      TEXT NOT NULL,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  resolved    INTEGER NOT NULL DEFAULT 0,
  UNIQUE (comment_id, visitor_hash)
);

-- Abuse-prevention blocks hold only keyed hashes, and they expire.
CREATE TABLE IF NOT EXISTS blocks (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL,      -- author | net
  hash       TEXT NOT NULL,
  reason     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS blocks_by_hash ON blocks(hash, expires_at);

-- Rate-limit hits, keyed by hashes only. Pruned after a day.
CREATE TABLE IF NOT EXISTS hits (
  key TEXT NOT NULL,
  at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hits_by_key ON hits(key, at);

-- Screening strikes, used to block repeated abusive submissions. Pruned after 7 days.
CREATE TABLE IF NOT EXISTS strikes (
  author_hash TEXT NOT NULL,
  net_hash    TEXT NOT NULL,
  severity    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
`;

// D1's exec() takes one statement per line, so split on semicolons.
export function schemaStatements() {
  return SCHEMA.replace(/--.*$/gm, '').split(';').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
