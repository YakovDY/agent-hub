/** `subagent.false_alarm` rows (E04 AD-68): one per mark or undo, `detail` the episode id. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openStore } from "../../store/db.ts";
import { FalseAlarmMetrics } from "./false-alarms.ts";

describe("FalseAlarmMetrics", () => {
  let dir: string;
  let db: Db;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-falsealarms-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    db.exec("PRAGMA foreign_keys = OFF");
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes one row per mark with origin marked or undone, started_at = ended_at", () => {
    const metrics = new FalseAlarmMetrics(db);
    metrics.record({
      sessionId: "s1",
      projectId: "p1",
      at: 5000,
      episodeId: "epi_1",
      marked: true,
    });
    metrics.record({
      sessionId: "s1",
      projectId: "p1",
      at: 6000,
      episodeId: "epi_1",
      marked: false,
    });
    expect(
      db
        .prepare(
          "SELECT name, session_id, project_id, started_at, ended_at, origin, detail FROM metric_events ORDER BY id",
        )
        .all(),
    ).toEqual([
      {
        name: "subagent.false_alarm",
        session_id: "s1",
        project_id: "p1",
        started_at: 5000,
        ended_at: 5000,
        origin: "marked",
        detail: "epi_1",
      },
      {
        name: "subagent.false_alarm",
        session_id: "s1",
        project_id: "p1",
        started_at: 6000,
        ended_at: 6000,
        origin: "undone",
        detail: "epi_1",
      },
    ]);
  });
});
