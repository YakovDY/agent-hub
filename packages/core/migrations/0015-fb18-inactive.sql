-- 0015-fb18-inactive: FB-18 inactive projects (plan-fb-18-inactive-projects).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- An inactive project is still recorded, but its requests send no notifications.
ALTER TABLE projects ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
