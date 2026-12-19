-- 0026-fb49-drop-hosts: FB-49 cleanup after P4b-3 (owed until the epic was accepted).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Drops the `hosts` table and the `meta` row `hook_field_census`: migration 0025 copied them
-- into the Claude plugin's storage (`provider_state`) and nothing reads them any more.
-- Order: the runner applies the files one after the other, each in its own transaction, and no
-- code runs between two of them (0025 is plain SQL; nothing copies later in code). So 0026 only
-- starts once 0025 has committed, and a start that stops between them resumes at 0026.
-- No second copy here on purpose: since 0025 the plugin owns the keys (it deletes a host key
-- when the host ends), and the frozen rows would bring dead hosts back.
-- Safe to run again: both statements do nothing when the table and the row are gone.
-- An older build refuses this store (`store_too_new`, exit 78); the way back is the
-- `backup/hub-pre-0026.db` the runner writes just before this file (docs/decisions.md).

DROP TABLE IF EXISTS hosts; -- its index `hosts_ended_at` goes with it
DELETE FROM meta WHERE key = 'hook_field_census';
