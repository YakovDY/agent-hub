-- 0010-e06-devices: E06 remote interfaces (arch-epic-remote-interfaces-and-mobile-app, Data schema, AD-72).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Where a device paired (`local` = a loopback host, `remote` = the tunnel name) and the form factor
-- it declared. Existing devices become local desktops.
ALTER TABLE devices ADD COLUMN origin TEXT NOT NULL DEFAULT 'local';
ALTER TABLE devices ADD COLUMN form_factor TEXT NOT NULL DEFAULT 'desktop';
