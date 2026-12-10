CREATE TABLE IF NOT EXISTS managers (
  email TEXT NOT NULL PRIMARY KEY COLLATE NOCASE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (email COLLATE BINARY = lower(email) AND length(email) BETWEEN 3 AND 254 AND instr(email,'@') > 1)
);
