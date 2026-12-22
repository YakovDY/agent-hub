-- 0028-fb83-device-role: FB-83 (AD-121), what a paired device may do. `person` is a browser or
-- app of the user; `core` is another hub that shows this one's agents and has an allowlist only.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
ALTER TABLE devices ADD COLUMN role TEXT NOT NULL DEFAULT 'person';
