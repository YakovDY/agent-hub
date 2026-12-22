-- 0030-fb83-command-starts: FB-83 R5, exactly-once commands. A steer command writes its row before
-- it runs, so a repeat after a crash or a lost result never runs it again. `state` `closed`: an
-- outcome query answered `never`, and the id is refused from then on (name and hash unknown).
-- `machine`: the other computer the command was for. Kept 24 h, as `commands`.
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
CREATE TABLE command_starts (
  command_id TEXT PRIMARY KEY,
  name TEXT,
  body_hash TEXT,
  device_id TEXT,
  machine TEXT,
  state TEXT NOT NULL CHECK (state IN ('started', 'closed')),
  created_at INTEGER NOT NULL
) STRICT;
