-- 0009-e04-watchdog: E04 watchdog log (arch-epic-subagent-watchdog, Data schema, AD-67).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Numbered at merge: renumber if another branch added 0009 first.
-- Transitions and codes only (spine AD-18): ids, kinds, states, times, reason codes and the
-- tool name in `detail_json`. Never trace text, tool input or a reply to an ask.

CREATE TABLE watchdog_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  episode_id TEXT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT,
  reason TEXT,
  detail_json TEXT
) STRICT;

CREATE INDEX watchdog_events_session_at ON watchdog_events (session_id, at);
CREATE INDEX watchdog_events_episode ON watchdog_events (episode_id);
