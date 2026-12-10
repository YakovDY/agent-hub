/** `subagent.ask` rows (E04 AD-68): the writer and the automatic count per local day. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openStore } from "../../store/db.ts";
import { AskMetrics, localDayStart } from "./asks.ts";

describe("AskMetrics", () => {
  let dir: string;
  let db: Db;
  let asks: AskMetrics;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-asks-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    asks = new AskMetrics(db);
    // `session_id` and `project_id` are foreign keys; the writer only needs rows to point at.
    db.exec("PRAGMA foreign_keys = OFF");
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes one row per ask with the origin and the channel, started_at = ended_at", () => {
    asks.record({ sessionId: "s1", projectId: "p1", at: 5000, origin: "auto", channel: "host" });
    expect(db.prepare("SELECT * FROM metric_events WHERE name = 'subagent.ask'").all()).toEqual([
      expect.objectContaining({
        name: "subagent.ask",
        session_id: "s1",
        project_id: "p1",
        started_at: 5000,
        ended_at: 5000,
        origin: "auto",
        detail: "host",
      }),
    ]);
  });

  it("counts automatic asks of the local day only", () => {
    const noon = new Date(2026, 11, 3, 12, 0).getTime();
    const day = localDayStart(noon);
    expect(new Date(day).getHours()).toBe(0);
    asks.record({ sessionId: "s1", projectId: null, at: day - 1, origin: "auto", channel: "host" });
    asks.record({ sessionId: "s1", projectId: null, at: day + 5, origin: "auto", channel: "host" });
    asks.record({ sessionId: "s2", projectId: null, at: noon, origin: "auto", channel: "plugin" });
    asks.record({ sessionId: "s2", projectId: null, at: noon, origin: "manual", channel: "host" });
    expect(asks.autoSince(noon)).toBe(2);
    expect(asks.autoSince(day - 1000)).toBe(3); // the previous day, counted from its midnight
  });
});
