/** FB-49 P2: the `provider_state` store (migration 0024). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openStore } from "./db.ts";
import { deleteProviderState, loadProviderState, putProviderState } from "./provider-state.ts";

describe("provider state store", () => {
  let dir: string;
  let db: Db;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-pstate-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("is a STRICT table with the documented columns", () => {
    const columns = (
      db.prepare("PRAGMA table_info(provider_state)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    expect(columns).toEqual(["provider", "key", "value_json", "updated_at"]);
    const strict = db
      .prepare("SELECT strict FROM pragma_table_list WHERE name = 'provider_state'")
      .get() as { strict: number };
    expect(strict.strict).toBe(1);
  });

  it("puts, replaces, loads per provider with sizes, and deletes", () => {
    putProviderState(db, "demo", "a", '{"n":1}', 1);
    putProviderState(db, "demo", "b", '"text"', 2);
    putProviderState(db, "other", "a", "7", 3);
    putProviderState(db, "demo", "a", '{"n":2}', 4);
    const demo = loadProviderState(db, "demo");
    expect([...demo.keys()]).toEqual(["a", "b"]);
    expect(demo.get("a")).toEqual({ value: { n: 2 }, bytes: 7 });
    expect(loadProviderState(db, "other").get("a")?.value).toBe(7);
    deleteProviderState(db, "demo", "a");
    expect([...loadProviderState(db, "demo").keys()]).toEqual(["b"]);
    expect(loadProviderState(db, "none").size).toBe(0);
  });

  it("skips a value that is no longer valid JSON", () => {
    db.prepare("INSERT INTO provider_state VALUES ('demo', 'bad', '{oops', 1)").run();
    putProviderState(db, "demo", "ok", "1", 2);
    expect([...loadProviderState(db, "demo").keys()]).toEqual(["ok"]);
  });
});
