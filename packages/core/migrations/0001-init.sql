-- 0001-init: E01 store (arch-epic-session-roster, Data schema and migrations, AD-32).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- The runner wraps it in BEGIN IMMEDIATE ... COMMIT together with PRAGMA user_version.
-- All times are epoch milliseconds.

CREATE TABLE projects (
  id TEXT PRIMARY KEY NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  color TEXT NOT NULL CHECK (color GLOB '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]'),
  palette_index INTEGER NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  cwd TEXT NOT NULL,
  title TEXT,
  origin TEXT NOT NULL,
  kind TEXT,
  state TEXT NOT NULL,
  state_since INTEGER NOT NULL,
  waiting_for TEXT,
  activity_kind TEXT NOT NULL,
  activity_since INTEGER NOT NULL,
  current_tool TEXT,
  live INTEGER NOT NULL,
  pid INTEGER,
  bg_id TEXT,
  bg_state TEXT,
  holder TEXT NOT NULL,
  end_reason TEXT,
  removed_at INTEGER,
  first_seen_at INTEGER NOT NULL,
  started_at INTEGER,
  last_activity_at INTEGER NOT NULL,
  last_hook_at INTEGER,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX sessions_project_activity ON sessions (project_id, last_activity_at DESC);
CREATE INDEX sessions_live ON sessions (live);

CREATE TABLE devices (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  public_key_jwk TEXT NOT NULL,
  key_thumbprint TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
) STRICT;

CREATE TABLE commands (
  command_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  body_hash TEXT NOT NULL,
  http_status INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  device_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX commands_created_at ON commands (created_at);

CREATE TABLE metric_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  session_id TEXT,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  origin TEXT,
  detail TEXT,
  censored INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX metric_events_name_started ON metric_events (name, started_at);
CREATE INDEX metric_events_open ON metric_events (session_id) WHERE ended_at IS NULL;

-- Buckets: b100 <=100 ms, b250, b500, b1000, b2000, b3000, b5000, b10000, b_over >10 s.
CREATE TABLE freshness_hourly (
  hour_start INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  source TEXT NOT NULL,
  count INTEGER,
  sum_ms INTEGER,
  max_ms INTEGER,
  b100 INTEGER,
  b250 INTEGER,
  b500 INTEGER,
  b1000 INTEGER,
  b2000 INTEGER,
  b3000 INTEGER,
  b5000 INTEGER,
  b10000 INTEGER,
  b_over INTEGER,
  PRIMARY KEY (hour_start, event_type, source)
) STRICT;

CREATE TABLE load_samples (
  at INTEGER PRIMARY KEY,
  cpu_self_ms INTEGER,
  cpu_poll_ms INTEGER,
  rss_bytes INTEGER,
  heap_used_bytes INTEGER,
  live_sessions INTEGER,
  polls INTEGER,
  hook_events INTEGER,
  ws_clients INTEGER
) STRICT;

-- Keys: install_id, hook_field_census, last_clean_shutdown_at, swttch_capabilities.
CREATE TABLE meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
) STRICT;
