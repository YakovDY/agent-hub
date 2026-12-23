-- FB-113: when the conversation was first started (epoch ms), as its provider read it; NULL: not known.
ALTER TABLE sessions ADD COLUMN created_at INTEGER;
