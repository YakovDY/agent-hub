-- 0012-e06-push: E06 phone alerts (arch-epic-remote-interfaces-and-mobile-app, Data schema, AD-75).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- One Web Push subscription per device; it dies with the device (revoke cascades). The endpoint is
-- a device address at the push service, not session content (AD-18). `failing_since` is the time
-- of the first failure in the current run of failures (NULL after a success), so doctor can tell
-- a day of failures from one.
CREATE TABLE push_subscriptions (
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_ok_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  failing_since INTEGER
) STRICT;
