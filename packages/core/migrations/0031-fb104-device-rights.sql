-- FB-104: rights a device has beyond its role, granted by this computer's user, separated by
-- spaces. Every pairing that exists starts without any.
ALTER TABLE devices ADD COLUMN rights TEXT NOT NULL DEFAULT '';
