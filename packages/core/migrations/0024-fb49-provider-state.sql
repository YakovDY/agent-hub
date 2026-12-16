-- 0024-fb49-provider-state: FB-49 (AD-105) the key-value storage a provider plugin keeps.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Metadata only (AD-18): a plugin keeps counters, pins and learned values here, never session
-- content. The core enforces at most 16 KiB per value, 1 MiB and 10 000 keys per provider. No
-- foreign keys: a row belongs to a provider id, not to a roster row. The `hosts` rows are not
-- copied here yet: Claude still writes `hosts`, and P4 moves them when it starts using storage.

CREATE TABLE provider_state (
  provider TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (provider, key)
) STRICT;
