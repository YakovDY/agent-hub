-- 0017-fb26-unseen: FB-26 unseen-update marker.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Metadata only (spine AD-18): epoch ms of the main agent's latest turn end and of the turn end
-- a hub client last showed. NULL on both: no marker (sessions from before this migration).

ALTER TABLE sessions ADD COLUMN last_turn_end_at INTEGER;
ALTER TABLE sessions ADD COLUMN seen_turn_end_at INTEGER;
