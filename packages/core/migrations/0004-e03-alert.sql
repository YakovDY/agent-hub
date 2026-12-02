-- 0004-e03-alert: E03 session alert mark (arch-epic-attention-and-approvals, Data schema, AD-58).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Numbered at merge: renumber if another branch added 0004 first.
-- Metadata only (spine AD-18): `alert` is a code (`turn_error`, open enum) and `alert_at` its
-- epoch ms; no error text is stored.

ALTER TABLE sessions ADD COLUMN alert TEXT;
ALTER TABLE sessions ADD COLUMN alert_at INTEGER;
