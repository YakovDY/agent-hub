-- 0029-fb83-foreign-projects: FB-83 (AD-119), a project may be a folder of another computer.
-- `owner` is the id of the machine that owns it (NULL: a folder of this computer), `remote_id` the
-- project's id there. The `root_path` of such a row is `@<owner>:<path>`: absolute on no OS, so
-- code that forgets the owner reaches nothing, and unique without rebuilding the table (a rebuild
-- would cascade-delete the sessions).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
ALTER TABLE projects ADD COLUMN owner TEXT;
ALTER TABLE projects ADD COLUMN remote_id TEXT;
CREATE UNIQUE INDEX projects_owner_remote ON projects (owner, remote_id) WHERE owner IS NOT NULL;
