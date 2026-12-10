-- 0018-e05-project-shape: E05 story 4 (AD-93), the slime shape a project has on the meadow.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- One of dome, drop, cube, eared; every existing project starts as a dome.
ALTER TABLE projects ADD COLUMN shape TEXT NOT NULL DEFAULT 'dome';
