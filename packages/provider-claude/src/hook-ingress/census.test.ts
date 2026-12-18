/** The hook census with last-seen times (E02 story 7): v2 shape, old shape, persist cadence. */
import { describe, expect, it } from "vitest";
import { memoryStorage } from "../storage.ts";
import { CENSUS_SEEN_PERSIST_MS, CENSUS_STORAGE_KEY, HookCensus } from "./census.ts";

describe("HookCensus times", () => {
  it("keeps a last-seen time per field and persists it as v2", () => {
    const storage = memoryStorage();
    const stored = () => storage.get(CENSUS_STORAGE_KEY);
    const census = new HookCensus(storage);
    census.add("Stop", ["session_id", "cwd"], 1000);
    expect(stored()).toEqual({ v: 2, events: { Stop: { cwd: 1000, session_id: 1000 } } });
    census.add("Stop", ["session_id"], 5000);
    expect(census.seenJSON()).toEqual({ Stop: { cwd: 1000, session_id: 5000 } });
    // Less than an hour later: memory moves, the store is not rewritten.
    expect(stored()).toEqual({ v: 2, events: { Stop: { cwd: 1000, session_id: 1000 } } });
    census.add("Stop", ["session_id"], 1000 + CENSUS_SEEN_PERSIST_MS);
    expect((stored() as { events: { Stop: { session_id: number } } }).events.Stop.session_id).toBe(
      1000 + CENSUS_SEEN_PERSIST_MS,
    );
    expect(new HookCensus(storage).seenJSON()).toEqual(census.seenJSON());
  });

  it("loads the E01 array shape with unknown times and fills them on the next sighting", () => {
    const storage = memoryStorage({ [CENSUS_STORAGE_KEY]: { Stop: ["cwd", "session_id"] } });
    const census = new HookCensus(storage);
    expect(census.toJSON()).toEqual({ Stop: ["cwd", "session_id"] });
    expect(census.seenJSON()).toEqual({ Stop: { cwd: null, session_id: null } });
    census.add("Stop", ["cwd"], 42);
    expect(storage.get(CENSUS_STORAGE_KEY)).toEqual({
      v: 2,
      events: { Stop: { cwd: 42, session_id: null } },
    });
  });

  it("starts empty when the stored value is not an object", () => {
    expect(new HookCensus(memoryStorage({ [CENSUS_STORAGE_KEY]: "nope" })).toJSON()).toEqual({});
    expect(new HookCensus(memoryStorage({ [CENSUS_STORAGE_KEY]: [1] })).toJSON()).toEqual({});
  });
});
