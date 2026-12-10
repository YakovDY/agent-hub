-- 0007-e02-hub-messages: E02 hub-sent messages (arch-epic-steer-and-launch, Data schema, AD-46).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- Metadata only (spine AD-18): `prompt_sha256` is the hex SHA-256 of the sent text; the text
-- itself is never stored. Kept to tell hub answers from PhpStorm ones (OKR-1).

CREATE TABLE hub_messages (
  id            TEXT PRIMARY KEY,
  session_id    TEXT NOT NULL,
  kind          TEXT NOT NULL,
  channel       TEXT NOT NULL,
  sdk_uuid      TEXT,
  prompt_sha256 TEXT NOT NULL,
  sent_at       INTEGER NOT NULL,
  matched_at    INTEGER
) STRICT;

CREATE INDEX hub_messages_session ON hub_messages (session_id, sent_at);
CREATE INDEX hub_messages_uuid ON hub_messages (sdk_uuid);
