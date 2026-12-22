/** Silence episodes (E04 AD-68): one `subagent.silence` row per episode, opened and closed once. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../../log.ts";
import { type Db, openStore } from "../../store/db.ts";
import { insertProject } from "../../store/projects.ts";
import { Metrics } from "./index.ts";
import { SILENCE_EVENT, SilenceEpisodes } from "./silence.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";

describe("silence episodes", () => {
  let dir: string;
  let db: Db;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-silence-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    insertProject(db, {
      id: "prj_A",
      root: { kind: "local", path: "/w/a" },
      name: "a",
      color: "#E5484D",
      paletteIndex: 0,
      createdAt: T0,
      updatedAt: T0,
    });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const rows = () =>
    db
      .prepare(
        "SELECT name, session_id, project_id, started_at, ended_at, origin, detail, censored FROM metric_events ORDER BY id",
      )
      .all();

  it("opens a row at silence start and closes it once with the origin", () => {
    const silence = new SilenceEpisodes(db);
    const id = silence.open(S1, "prj_A", T0);
    expect(rows()).toEqual([
      {
        name: SILENCE_EVENT,
        session_id: S1,
        project_id: "prj_A",
        started_at: T0,
        ended_at: null,
        origin: null,
        detail: null,
        censored: 0,
      },
    ]);
    silence.close(id, T0 + 30_000, "flagged", "not_asked");
    silence.close(id, T0 + 99_000, "recovered", "not_asked"); // a closed row never reopens
    expect(rows()).toEqual([
      expect.objectContaining({ ended_at: T0 + 30_000, origin: "flagged", detail: "not_asked" }),
    ]);
  });

  it("finds the open row of a session by start time (after a restart) and ignores closed ones", () => {
    const silence = new SilenceEpisodes(db);
    const id = silence.open(S1, "prj_A", T0);
    expect(silence.findOpen(S1, T0)).toBe(id);
    expect(silence.findOpen(S1, T0 + 1)).toBeNull();
    silence.close(id, T0 + 1000, "reset", "not_asked");
    expect(silence.findOpen(S1, T0)).toBeNull();
    expect(silence.close(null, T0, "reset", "not_asked")).toBeUndefined();
  });

  it("closeOrphans closes every open row not kept, as reset", () => {
    const silence = new SilenceEpisodes(db);
    const keep = silence.open(S1, "prj_A", T0) as number;
    const orphan = silence.open(S1, "prj_A", T0 + 1) as number;
    silence.closeOrphans(new Set([keep]), T0 + 5000);
    expect(silence.findOpen(S1, T0)).toBe(keep);
    expect(silence.findOpen(S1, T0 + 1)).toBeNull();
    const row = db.prepare("SELECT origin, ended_at FROM metric_events WHERE id = ?").get(orphan);
    expect(row).toEqual({ origin: "reset", ended_at: T0 + 5000 });
  });

  it("is exposed as metrics.silence and a store error is logged, never thrown", () => {
    const lines: string[] = [];
    const metrics = new Metrics({
      db,
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => lines.push(l) }),
    });
    expect(metrics.silence.open(S1, "prj_A", T0)).not.toBeNull();
    db.exec("DROP TABLE metric_events");
    expect(metrics.silence.open(S1, "prj_A", T0)).toBeNull();
    expect(lines.join("")).toContain("metrics_silence_failed");
  });
});
