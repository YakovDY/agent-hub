-- 0020-fb50-project-idle-settings: FB-50, per-project idle and noise settings.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- ignored_folders: JSON array of relative subfolders whose sessions never enter the roster.
-- sleep_sweep_ms: remove a session from the roster after this long asleep; NULL means never.
-- group_asleep: clients collapse the project's asleep sessions into one row.
ALTER TABLE projects ADD COLUMN ignored_folders TEXT NOT NULL DEFAULT '[]';
ALTER TABLE projects ADD COLUMN sleep_sweep_ms INTEGER DEFAULT 86400000;
ALTER TABLE projects ADD COLUMN group_asleep INTEGER NOT NULL DEFAULT 1;
