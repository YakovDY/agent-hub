-- 0022-fb62-uploads: FB-62 uploaded files kept for 12 h. Metadata only (AD-18): the bytes live in
-- <home>/uploads/<session_id | staged>/<ulid>-<safe_name>, derived from these columns, never here.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- session_id is NULL while staged (the launch form) and has no foreign key: a file may be
-- uploaded for a session before its row exists, and an audit row outlives the session's.
-- Deleted rows are purged 7 days after deleted_at (retention).

CREATE TABLE uploads (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  device_id TEXT NOT NULL,
  safe_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  sent_at INTEGER,
  message_id TEXT,
  deleted_at INTEGER
) STRICT;
CREATE INDEX uploads_session ON uploads (session_id);
CREATE INDEX uploads_live_expiry ON uploads (expires_at) WHERE deleted_at IS NULL;
