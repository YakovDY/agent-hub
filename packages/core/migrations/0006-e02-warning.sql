-- 0006-e02-warning: E02 session warning (arch-epic-steer-and-launch, Data schema, AD-42, AD-43).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Numbered at merge: renumber if another branch added 0005 first.
-- Metadata only (spine AD-18): `warning` is a code (`continued_in_hub`, `second_writer`, open
-- enum) or NULL; no text is stored.

ALTER TABLE sessions ADD COLUMN warning TEXT;
