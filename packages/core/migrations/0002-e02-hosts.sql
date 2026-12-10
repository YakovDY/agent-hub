-- 0002-e02-hosts: E02 session hosts (arch-epic-steer-and-launch, Data schema, AD-39).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Numbered at merge: renumber if another branch added 0002 first.
-- One row per host process the hub started for a session; metadata only (AD-18).

CREATE TABLE hosts (
  session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  host_pid INTEGER NOT NULL,
  claude_pid INTEGER,
  socket_path TEXT NOT NULL,
  origin TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  exit_reason TEXT
) STRICT;

CREATE INDEX hosts_ended_at ON hosts (ended_at);
