-- 0011-e03-attention-input: E03 story 4 (prompts survive restart, AD-56).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- The raw tool input and session-scope suggestions of an OPEN request (JSON `{input, suggestions}`),
-- so a restarted core can answer it exactly as asked. Set only while the row is open; nulled in
-- the resolving statement and by retention, like `detail_json` (AD-18).
ALTER TABLE attention_requests ADD COLUMN input_json TEXT;
