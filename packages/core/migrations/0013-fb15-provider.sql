-- 0013-fb15-provider: FB-15 agent providers (brief-agent-providers, plan-fb-15-1).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- The provider of a session: `claude` for the built-in one, else the id a configured plugin
-- reports. Fixed at first sight; ids of other providers carry the provider id as a prefix.
ALTER TABLE sessions ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude';
