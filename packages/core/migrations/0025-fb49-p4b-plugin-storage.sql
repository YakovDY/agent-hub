-- 0025-fb49-p4b-plugin-storage: FB-49 P4b-3 (AD-104, AD-105) the Claude plugin keeps its session
-- hosts and its hook field census in its own storage (`provider_state`), not in core tables.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Drops nothing: `hosts` and `meta.hook_field_census` stay frozen so an older build still boots
-- after `PRAGMA user_version = 24`; a cleanup migration after the epic gate drops them.
-- Safe to run again (a store put back to user_version 24): the open rows replace their keys.

-- Open hosts: key `host/<session_id>`. Ended rows are not copied (nothing reads them).
INSERT INTO provider_state (provider, key, value_json, updated_at)
SELECT 'claude',
       'host/' || session_id,
       json_object(
         'hostPid', host_pid,
         'claudePid', claude_pid,
         'socketPath', socket_path,
         'origin', origin,
         'startedAt', started_at
       ),
       started_at
FROM hosts
WHERE ended_at IS NULL
ON CONFLICT (provider, key) DO UPDATE
  SET value_json = excluded.value_json, updated_at = excluded.updated_at;

-- The hook field census (v2 or E01 shape): the same JSON under `hookFieldCensus`.
INSERT INTO provider_state (provider, key, value_json, updated_at)
SELECT 'claude', 'hookFieldCensus', value, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM meta
WHERE key = 'hook_field_census' AND json_valid(value)
ON CONFLICT (provider, key) DO UPDATE
  SET value_json = excluded.value_json, updated_at = excluded.updated_at;

-- A session that has any `hosts` row was prompted: the prompt-less ghost rule no longer looks
-- at `hosts`, so the fact moves onto the session.
UPDATE sessions
SET prompted = 1
WHERE prompted IS NOT 1
  AND EXISTS (SELECT 1 FROM hosts WHERE hosts.session_id = sessions.session_id);
