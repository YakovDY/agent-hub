-- 0007-e04-subagents: E04 tracked subagents (arch-epic-subagent-watchdog, Data schema, AD-61,
-- AD-62). Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Numbered at merge: renumber if another branch added 0007 first.
-- Metadata only (spine AD-18): ids, type, shape, states, times, the open tool's id, name and
-- start. Never `background_tasks` descriptions, tool input, prompt text or trace content.
-- `transcript_path` is a path (metadata, like the sessions table's own fields): it lets a
-- restart find `<dirname>/<session_id>/subagents/agent-<id>.meta.json`.

CREATE TABLE subagents (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_type TEXT NOT NULL,
  shape TEXT NOT NULL,
  parent_tool_use_id TEXT,
  state TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT,
  last_sign_at INTEGER NOT NULL,
  silent_since INTEGER,
  episode_id TEXT,
  flagged_at INTEGER,
  flag_reason TEXT,
  asked_at INTEGER,
  long_running_at INTEGER,
  open_tool_use_id TEXT,
  open_tool_name TEXT,
  open_tool_started_at INTEGER,
  transcript_path TEXT,
  PRIMARY KEY (session_id, agent_id)
) STRICT;

CREATE INDEX subagents_unfinished ON subagents (state) WHERE state <> 'finished';
