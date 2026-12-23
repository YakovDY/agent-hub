import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Db, openStore } from "./db.ts";
import { folderTrustedAt, folderTrustKnown, insertProject, markFolderTrusted } from "./projects.ts";
import {
  loadSessions,
  projectSessionCwds,
  removePromptlessGhosts,
  type SessionRecord,
  sleepProviderSessions,
  toWireSession,
  upsertSession,
} from "./sessions.ts";

const T = Date.parse("2026-12-01T10:00:00.000Z");

function record(extra: Partial<SessionRecord> = {}): SessionRecord {
  return {
    sessionId: "11111111-1111-4111-8111-111111111111",
    projectId: "prj_A",
    cwd: "/w/a/src",
    relativeCwd: "src",
    title: "<b>title</b>",
    hubTitle: null,
    origin: "cli",
    kind: "interactive",
    state: "waiting",
    stateSince: T,
    waitingFor: "permission_prompt",
    activityKind: "calling_user",
    activitySince: T + 1,
    currentTool: null,
    live: true,
    pid: 4242,
    backgroundId: null,
    provider: "claude",
    backgroundState: null,
    holder: "none",
    endReason: null,
    removedAt: null,
    firstSeenAt: T - 10,
    startedAt: T - 1000,
    lastActivityAt: T + 2,
    lastHookAt: null,
    alert: null,
    alertAt: null,
    lastTurnEndAt: null,
    seenTurnEndAt: null,
    prompted: true,
    warning: null,
    updatedAt: T + 3,
    ...extra,
  };
}

describe("sessions store", () => {
  let dir: string;
  let db: Db;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-sessions-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    insertProject(db, {
      id: "prj_A",
      root: { kind: "local", path: "/w/a" },
      name: "a",
      color: "#E5484D",
      paletteIndex: 0,
      createdAt: T,
      updatedAt: T,
    });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the folder trust answer once; a stored session never stands in for it (FB-95)", () => {
    expect(folderTrustedAt(db, "prj_A")).toBeNull();
    expect(folderTrustKnown(db, "prj_A")).toBe(false);
    markFolderTrusted(db, "prj_A", 100);
    markFolderTrusted(db, "prj_A", 200);
    expect(folderTrustedAt(db, "prj_A")).toBe(100);
    expect(folderTrustKnown(db, "prj_A")).toBe(true);
    db.prepare("UPDATE projects SET folder_trusted_at = NULL").run();
    upsertSession(db, record({ removedAt: T + 5 }));
    upsertSession(
      db,
      record({ sessionId: "reference:s1", provider: "reference", cwd: "/w/a/docs" }),
    );
    expect(folderTrustKnown(db, "prj_A")).toBe(false);
  });

  it("writes exactly the arch-epic's metadata columns", () => {
    const columns = (
      db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    expect(columns).toEqual([
      "session_id",
      "project_id",
      "cwd",
      "title",
      "origin",
      "kind",
      "state",
      "state_since",
      "waiting_for",
      "activity_kind",
      "activity_since",
      "current_tool",
      "live",
      "pid",
      "bg_id",
      "bg_state",
      "holder",
      "end_reason",
      "removed_at",
      "first_seen_at",
      "started_at",
      "last_activity_at",
      "last_hook_at",
      "updated_at",
      "alert",
      "alert_at",
      "warning",
      "provider",
      "last_turn_end_at",
      "seen_turn_end_at",
      "prompted",
      "hub_title",
      "created_at",
    ]);
    upsertSession(db, record());
    const raw = db.prepare("SELECT * FROM sessions").get() as Record<string, unknown>;
    expect(Object.keys(raw)).toEqual(columns);
    expect(raw).toMatchObject({ cwd: "/w/a/src", live: 1, waiting_for: "permission_prompt" });
  });

  it("round-trips a record, deriving relativeCwd from the project root", () => {
    upsertSession(db, record());
    expect(loadSessions(db)).toEqual([record()]);
  });

  it("round-trips the hub title (FB-57), which tops the wire title", () => {
    upsertSession(db, record({ hubTitle: "Mine" }));
    const [loaded] = loadSessions(db);
    expect(loaded?.hubTitle).toBe("Mine");
    expect(toWireSession(loaded as SessionRecord)).toMatchObject({
      title: "Mine",
      hubTitle: "Mine",
    });
    upsertSession(db, record({ hubTitle: null }));
    expect(toWireSession(loadSessions(db)[0] as SessionRecord)).toMatchObject({
      title: "<b>title</b>",
      hubTitle: null,
    });
  });

  it("round-trips the alert mark (AD-58) and clears it", () => {
    upsertSession(db, record({ alert: "turn_error", alertAt: T + 5 }));
    expect(db.prepare("SELECT alert, alert_at FROM sessions").get()).toEqual({
      alert: "turn_error",
      alert_at: T + 5,
    });
    expect(loadSessions(db)).toEqual([record({ alert: "turn_error", alertAt: T + 5 })]);
    upsertSession(db, record());
    expect(loadSessions(db)[0]).toMatchObject({ alert: null, alertAt: null });
  });

  it("round-trips the FB-26 turn-end columns; the wire marker is the latest unseen turn end", () => {
    upsertSession(db, record({ lastTurnEndAt: T + 10, seenTurnEndAt: null }));
    expect(db.prepare("SELECT last_turn_end_at, seen_turn_end_at FROM sessions").get()).toEqual({
      last_turn_end_at: T + 10,
      seen_turn_end_at: null,
    });
    expect(loadSessions(db)).toEqual([record({ lastTurnEndAt: T + 10, seenTurnEndAt: null })]);
    expect(toWireSession(record({ lastTurnEndAt: T + 10 })).unseenTurnEndAt).toBe(
      new Date(T + 10).toISOString(),
    );
    expect(toWireSession(record({ lastTurnEndAt: T + 10, seenTurnEndAt: T + 10 }))).toMatchObject({
      unseenTurnEndAt: null,
    });
    // A session from before the migration (both NULL) has no marker.
    expect(toWireSession(record()).unseenTurnEndAt).toBeNull();
    upsertSession(db, record({ lastTurnEndAt: T + 10, seenTurnEndAt: T + 10 }));
    expect(loadSessions(db)[0]).toMatchObject({ seenTurnEndAt: T + 10 });
  });

  it("round-trips the warning code (E02 story 4) and clears it", () => {
    upsertSession(db, record({ holder: "host", warning: "continued_in_hub" }));
    expect(db.prepare("SELECT warning FROM sessions").get()).toEqual({
      warning: "continued_in_hub",
    });
    expect(loadSessions(db)).toEqual([record({ holder: "host", warning: "continued_in_hub" })]);
    expect(toWireSession(record({ warning: "second_writer" }))).toMatchObject({
      warning: "second_writer",
    });
    upsertSession(db, record());
    expect(loadSessions(db)[0]).toMatchObject({ warning: null });
  });

  it("FB-15: sleepProviderSessions sleeps live provider rows only; history cwds skip them", () => {
    upsertSession(db, record());
    upsertSession(
      db,
      record({
        sessionId: "demo:s1",
        provider: "demo",
        cwd: "/w/a/plugin-dir",
        state: "working",
        waitingFor: "x",
        activityKind: "running",
        currentTool: "Bash",
      }),
    );
    expect(projectSessionCwds(db, "prj_A", "claude")).toEqual(["/w/a/src"]);
    sleepProviderSessions(db, T + 500, ["claude"]);
    const rows = loadSessions(db);
    const claude = rows.find((r) => r.sessionId !== "demo:s1");
    const demo = rows.find((r) => r.sessionId === "demo:s1");
    expect(claude).toMatchObject({ live: true, state: "waiting" });
    expect(demo).toMatchObject({
      live: false,
      state: "asleep",
      activityKind: "sleeping",
      currentTool: null,
      waitingFor: null,
      stateSince: T + 500,
      activitySince: T + 500,
      updatedAt: T + 500,
    });
    // FB-94: with no `resume` provider listed, every live session sleeps.
    sleepProviderSessions(db, T + 600, []);
    expect(loadSessions(db).map((r) => r.live)).toEqual([false, false]);
  });

  it("updates in place, keeping project and first sight", () => {
    upsertSession(db, record());
    upsertSession(
      db,
      record({ state: "asleep", live: false, firstSeenAt: 0, waitingFor: null, pid: null }),
    );
    const [loaded] = loadSessions(db);
    expect(loaded).toMatchObject({ state: "asleep", live: false, firstSeenAt: T - 10, pid: null });
    expect(db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 1 });
  });

  it("maps to a contract-valid wire session", () => {
    const wire = Session.omit({
      steer: true,
      attentionCount: true,
      artifactCount: true,
      subagentCounts: true,
    }).parse(toWireSession(record({ relativeCwd: "" })));
    expect(wire).toMatchObject({
      relativeCwd: "",
      stateSince: new Date(T).toISOString(),
      activity: { kind: "calling_user", since: new Date(T + 1).toISOString(), tool: null },
      startedAt: new Date(T - 1000).toISOString(),
      title: "<b>title</b>",
      alert: null,
      alertAt: null,
      unseenTurnEndAt: null,
    });
    expect(toWireSession(record({ alert: "turn_error", alertAt: T + 5 }))).toMatchObject({
      alert: "turn_error",
      alertAt: new Date(T + 5).toISOString(),
    });
  });

  it("refuses a session of an unknown project (foreign key)", () => {
    expect(() => upsertSession(db, record({ projectId: "prj_gone" }))).toThrow();
  });

  describe("removePromptlessGhosts (FB-34 start-up cleanup)", () => {
    const ID = (n: number) => `0000000${n}-1111-4111-8111-111111111111`;
    const ghost = (n: number, extra: Partial<SessionRecord> = {}) =>
      record({
        sessionId: ID(n),
        live: false,
        state: "asleep",
        activityKind: "sleeping",
        waitingFor: null,
        origin: "cli",
        kind: "interactive",
        startedAt: T,
        firstSeenAt: T,
        lastActivityAt: T + 4000,
        prompted: null,
        ...extra,
      });
    const removed = () =>
      (
        db.prepare("SELECT session_id FROM sessions WHERE removed_at IS NOT NULL").all() as Array<{
          session_id: string;
        }>
      ).map((r) => r.session_id);

    it("flags a legacy row that meets every condition, and marked rows with no turn", () => {
      upsertSession(db, ghost(1));
      upsertSession(db, ghost(2, { prompted: false, lastActivityAt: T + 900_000 }));
      expect(removePromptlessGhosts(db, T + 1_000_000, "claude")).toBe(2);
      expect(removed().sort()).toEqual([ID(1), ID(2)]);
    });

    it("keeps every legacy row that misses one condition", () => {
      upsertSession(db, ghost(1, { lastTurnEndAt: T + 100 }));
      upsertSession(db, ghost(2, { lastActivityAt: T + 60_000 }));
      upsertSession(db, ghost(3, { live: true, state: "idle" }));
      upsertSession(db, ghost(4, { origin: "hub" }));
      upsertSession(db, ghost(5, { state: "working" }));
      upsertSession(db, ghost(6, { alert: "turn_error", alertAt: T + 10 }));
      upsertSession(db, ghost(7));
      db.prepare(
        "INSERT INTO metric_events (name, session_id, started_at) VALUES ('wait', ?, ?)",
      ).run(ID(7), T);
      // A legacy row with a `hosts` row is kept by migration 0025 (`prompted = 1`; migrate.test.ts).
      upsertSession(db, ghost(9, { prompted: true }));
      upsertSession(db, ghost(10, { prompted: false, lastTurnEndAt: T + 1 }));
      upsertSession(db, ghost(11, { removedAt: T + 5 }));
      expect(removePromptlessGhosts(db, T + 1_000_000, "claude")).toBe(0);
      expect(removed()).toEqual([ID(11)]);
    });
  });
});
