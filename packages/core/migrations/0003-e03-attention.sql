-- 0003-e03-attention: E03 attention requests (arch-epic-attention-and-approvals, Data schema,
-- AD-50, AD-51, AD-59).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Numbered at merge: renumber if another branch added 0003 first.
-- Metadata only (spine AD-18): `detail_json` holds the request's display text while the row is
-- `open` and is set to NULL in the transaction that resolves it. Answers the user types (deny
-- messages) are never stored; only `decision`.

CREATE TABLE attention_requests (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_id TEXT,
  kind TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  tool_use_id TEXT,
  prompt_id TEXT,
  input_sha256 TEXT,
  host_request_id TEXT,
  channel TEXT NOT NULL,
  state TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT,
  decision TEXT,
  device_id TEXT,
  desk INTEGER NOT NULL,
  detail_json TEXT
) STRICT;

CREATE INDEX attention_requests_state ON attention_requests (state);
CREATE INDEX attention_requests_session_opened ON attention_requests (session_id, opened_at);
CREATE UNIQUE INDEX attention_requests_session_tool_use
  ON attention_requests (session_id, tool_use_id) WHERE tool_use_id IS NOT NULL;
