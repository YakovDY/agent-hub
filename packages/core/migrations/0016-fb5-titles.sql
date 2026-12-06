-- 0016-fb5-titles: FB-5 readable titles (plan-fb-5-readable-titles).
-- Forward-only: never edit this file once shipped; append NNNN-<name>.sql instead.
-- FB-5: only the title typed into the hub's launch form is stored (AD-18); hook, poll and SDK
-- titles live in memory and are read again at boot.
UPDATE sessions SET title = NULL WHERE origin <> 'hub';
