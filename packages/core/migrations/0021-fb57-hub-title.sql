-- 0021-fb57-hub-title: FB-57 the hub's own session title.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Set by the user through `sessions.rename`; top of the AD-25 title precedence. NULL = none
-- (Claude's title applies). Typed by the user, never read from a session's files.

ALTER TABLE sessions ADD COLUMN hub_title TEXT;
