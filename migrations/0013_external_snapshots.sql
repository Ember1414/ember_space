-- External read-only data never shares columns with owner-curated project content.
CREATE TABLE IF NOT EXISTS external_snapshots (
  source TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS maintenance_jobs (
  name TEXT PRIMARY KEY,
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  locked_until TEXT,
  lock_token TEXT
);
