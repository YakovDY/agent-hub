-- 0023-fb72-session-settings: FB-72 the model and effort the hub holds per session.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Metadata only (AD-18): levels and model ids, never content. No foreign keys: a row may be
-- written for a session the roster lists later, and an audit row outlives the session's.
--
-- session_settings.effort_level: the effort the user chose in the hub; Claude Code does not keep
-- an effort across a resume, so the core re-applies it on every host start and continue.
-- NULL = none chosen (the model's default applies).
--
-- session_setting_events: one row per switch the hub itself made (an effort switch writes nothing
-- to the transcript, so the conversation shows it from here, merged by time). axis is 'effort' or
-- 'model'; from_value / to_value are effort levels or model ids, NULL = default / unknown.

CREATE TABLE session_settings (
  session_id TEXT PRIMARY KEY,
  effort_level TEXT,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE session_setting_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  axis TEXT NOT NULL,
  from_value TEXT,
  to_value TEXT,
  device_id TEXT
) STRICT;

CREATE INDEX session_setting_events_session ON session_setting_events (session_id, at);
