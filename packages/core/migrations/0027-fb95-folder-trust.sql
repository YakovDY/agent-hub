-- 0027-fb95-folder-trust: FB-95, the user's answer to "trust this folder?" is kept per project.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- folder_trusted_at: epoch ms of the answer; NULL means the hub has not asked or it was not given.
ALTER TABLE projects ADD COLUMN folder_trusted_at INTEGER;
