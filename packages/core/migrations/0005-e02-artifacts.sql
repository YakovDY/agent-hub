-- 0005-e02-artifacts: E02 artifacts shared through `share_artifact` (arch-epic-steer-and-launch,
-- Data schema and migrations, AD-45; story 6).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Numbered at merge: renumber if another branch added 0005 first.
-- Metadata only (spine AD-18): an index row per share (where the file is, its title and note,
-- size, sha256, mtime and re-check state). File bytes are never stored; the content route reads
-- them on demand from `path`. Rows follow their session and project (cascade).

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tool_use_id TEXT NOT NULL UNIQUE,
  path TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  title TEXT NOT NULL,
  note TEXT,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  mtime_ms INTEGER NOT NULL,
  state TEXT NOT NULL,
  shared_at INTEGER NOT NULL
) STRICT;

CREATE INDEX artifacts_session_shared ON artifacts (session_id, shared_at DESC);
