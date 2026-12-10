-- 0019-fb34-prompted: FB-34 "prompted" fact.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Metadata only (spine AD-18): 1 = the session had a prompt, a turn or hub involvement, 0 = the hub saw
-- it start through a SessionStart hook and no prompt has come since, NULL = unknown (rows from
-- before this migration; the start-up cleanup treats them conservatively).

ALTER TABLE sessions ADD COLUMN prompted INTEGER;
