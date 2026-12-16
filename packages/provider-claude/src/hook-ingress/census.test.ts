/** The hook census with last-seen times (E02 story 7): v2 shape, old shape, persist cadence. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Db, getMeta, openStore, setMeta } from "@agent-hub/core/internal/store/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CENSUS_META_KEY, CENSUS_SEEN_PERSIST_MS, HookCensus } from "./census.ts";

describe("HookCensus times", () => {
  let dir: string;
  let db: Db;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-census-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const stored = () => JSON.parse(getMeta(db, CENSUS_META_KEY) ?? "null");

  it("keeps a last-seen time per field and persists it as v2", () => {
    const census = new HookCensus(db);
    census.add("Stop", ["session_id", "cwd"], 1000);
    expect(stored()).toEqual({ v: 2, events: { Stop: { cwd: 1000, session_id: 1000 } } });
    census.add("Stop", ["session_id"], 5000);
    expect(census.seenJSON()).toEqual({ Stop: { cwd: 1000, session_id: 5000 } });
    // Less than an hour later: memory moves, the store is not rewritten.
    expect(stored().events.Stop.session_id).toBe(1000);
    census.add("Stop", ["session_id"], 1000 + CENSUS_SEEN_PERSIST_MS);
    expect(stored().events.Stop.session_id).toBe(1000 + CENSUS_SEEN_PERSIST_MS);
    expect(new HookCensus(db).seenJSON()).toEqual(census.seenJSON());
  });

  it("loads the E01 array shape with unknown times and fills them on the next sighting", () => {
    setMeta(db, CENSUS_META_KEY, JSON.stringify({ Stop: ["cwd", "session_id"] }));
    const census = new HookCensus(db);
    expect(census.toJSON()).toEqual({ Stop: ["cwd", "session_id"] });
    expect(census.seenJSON()).toEqual({ Stop: { cwd: null, session_id: null } });
    census.add("Stop", ["cwd"], 42);
    expect(stored()).toEqual({ v: 2, events: { Stop: { cwd: 42, session_id: null } } });
  });
});
