/**
 * Wait episodes (criteria 2, 3) on an injected clock: open, `waitingFor` change, close, idle is
 * no wait, the reconcile's deferred close and censoring, a restart's reload, project removal.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Change } from "@agent-hub/provider-claude/sessions";
import type { Signal } from "@agent-hub/provider-claude/signals";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../../log.ts";
import { type Db, openStore } from "../../store/db.ts";
import { deleteProject, insertProject } from "../../store/projects.ts";
import type { Stamp } from "../clock.ts";
import { Metrics } from "./index.ts";
import { type WaitRecord, WaitTracker } from "./waits.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";

function rec(sessionId: string, state: string, waitingFor: string | null = null): WaitRecord {
  return { sessionId, projectId: "prj_A", state, waitingFor };
}

describe("wait episodes", () => {
  let dir: string;
  let db: Db;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-waits-"));
    db = await openStore({ path: join(dir, "hub.db"), backupDir: dir });
    for (const id of ["prj_A", "prj_B"]) {
      insertProject(db, {
        id,
        root: { kind: "local", path: `/w/${id}` },
        name: id,
        color: "#E5484D",
        paletteIndex: 0,
        createdAt: T0,
        updatedAt: T0,
      });
    }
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
  const live = { deferClose: false };

  it("opens on entering waiting, keeps one episode through a waitingFor change, closes on leaving", () => {
    const waits = new WaitTracker(db);
    waits.observe(rec(S1, "working"), "hook:UserPromptSubmit", T0, live);
    expect(rows()).toEqual([]);
    waits.observe(rec(S1, "waiting", "permission_prompt"), "hook:PermissionRequest", T0 + 10, live);
    waits.observe(rec(S1, "waiting", "question"), "poll", T0 + 500, live);
    expect(waits.openSessions()).toEqual([S1]);
    waits.observe(rec(S1, "working"), "hook:PostToolUse", T0 + 4010, live);
    expect(rows()).toEqual([
      {
        name: "session.wait",
        session_id: S1,
        project_id: "prj_A",
        started_at: T0 + 10,
        ended_at: T0 + 4010,
        origin: "hook:PermissionRequest",
        detail: "permission_prompt",
        censored: 0,
      },
    ]);
    expect(waits.openSessions()).toEqual([]);
  });

  it("a close never ends before the start (a poll's earlier source time)", () => {
    const waits = new WaitTracker(db);
    waits.observe(rec(S1, "waiting", "input_needed"), "hook:Notification", T0 + 1000, live);
    waits.observe(rec(S1, "idle"), "poll", T0 + 200, live);
    expect(rows()).toEqual([
      expect.objectContaining({ started_at: T0 + 1000, ended_at: T0 + 1000, censored: 0 }),
    ]);
  });

  it("idle after Stop or idle_prompt is no wait", () => {
    const waits = new WaitTracker(db);
    waits.observe(rec(S1, "working"), "hook:UserPromptSubmit", T0, live);
    waits.observe(rec(S1, "idle"), "hook:Stop", T0 + 100, live);
    waits.observe(rec(S1, "idle"), "hook:Notification", T0 + 200, live);
    waits.observe(rec(S1, "idle"), "poll", T0 + 300, live);
    expect(rows()).toEqual([]);
  });

  it("a reconcile's own change does not close; its waits step keeps the still-waiting and censors the rest", () => {
    const waits = new WaitTracker(db);
    waits.observe(rec(S1, "waiting", "permission_prompt"), "hook:PermissionRequest", T0, live);
    waits.observe(rec(S2, "waiting", "question"), "hook:PreToolUse", T0 + 5, live);
    // The reconcile poll shows S1 gone and S2 still waiting.
    waits.observe(rec(S1, "asleep"), "reconcile", T0 + 60_000, { deferClose: true });
    expect(waits.openSessions().sort()).toEqual([S1, S2]);
    waits.closeAtReconcile((sid) => sid === S2, T0 + 61_000);
    expect(rows()).toEqual([
      expect.objectContaining({ session_id: S1, ended_at: T0 + 61_000, censored: 1 }),
      expect.objectContaining({ session_id: S2, ended_at: null, censored: 0 }),
    ]);
    expect(waits.openSessions()).toEqual([S2]);
  });

  it("reloads open episodes after a restart; the start reconcile settles them", () => {
    const before = new WaitTracker(db);
    before.observe(rec(S1, "waiting", "permission_prompt"), "hook:PermissionRequest", T0, live);
    before.observe(rec(S2, "waiting", "question"), "poll", T0 + 1, live);
    // The core stops; a new one loads the open rows.
    const after = new WaitTracker(db);
    after.load();
    expect(after.openSessions().sort()).toEqual([S1, S2]);
    after.closeAtReconcile((sid) => sid === S1, T0 + 300_000);
    // S1 is still waiting: the next hook closes it normally.
    after.observe(rec(S1, "working"), "hook:PostToolUse", T0 + 301_000, live);
    expect(rows()).toEqual([
      expect.objectContaining({ session_id: S1, ended_at: T0 + 301_000, censored: 0 }),
      expect.objectContaining({ session_id: S2, ended_at: T0 + 300_000, censored: 1 }),
    ]);
  });

  it("a loaded episode closed by a hook before the start reconcile is censored", () => {
    new WaitTracker(db).observe(
      rec(S1, "waiting", "permission_prompt"),
      "hook:PermissionRequest",
      T0,
      live,
    );
    const after = new WaitTracker(db);
    after.load();
    // The hook port binds before reconcile(start) finishes: this hook ends the old episode.
    after.observe(rec(S1, "working"), "hook:PostToolUse", T0 + 300_000, live);
    // A new episode opened before the reconcile is a normal one.
    after.observe(rec(S1, "waiting", "question"), "hook:PreToolUse", T0 + 301_000, live);
    after.closeAtReconcile(() => true, T0 + 302_000);
    after.observe(rec(S1, "working"), "hook:PostToolUse", T0 + 305_000, live);
    expect(rows()).toEqual([
      expect.objectContaining({ started_at: T0, ended_at: T0 + 300_000, censored: 1 }),
      expect.objectContaining({ started_at: T0 + 301_000, ended_at: T0 + 305_000, censored: 0 }),
    ]);
  });

  it("a removed project's open waits close censored, after its row is gone", () => {
    const waits = new WaitTracker(db);
    waits.observe(rec(S1, "waiting", "permission_prompt"), "hook:PermissionRequest", T0, live);
    waits.observe(
      { sessionId: S2, projectId: "prj_B", state: "waiting", waitingFor: "question" },
      "poll",
      T0,
      live,
    );
    deleteProject(db, "prj_A");
    waits.censorProject("prj_A", T0 + 9000);
    expect(rows()).toEqual([
      expect.objectContaining({
        session_id: S1,
        project_id: null,
        ended_at: T0 + 9000,
        censored: 1,
      }),
      expect.objectContaining({ session_id: S2, project_id: "prj_B", ended_at: null }),
    ]);
    expect(waits.openSessions()).toEqual([S2]);
  });
});

describe("Metrics: wait sources and reconcile records", () => {
  let dir: string;
  let db: Db;
  let lines: string[];
  let metrics: Metrics;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-metrics-"));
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
    lines = [];
    metrics = new Metrics({ db, log: createLogger({ dir: null, stderr: (l) => lines.push(l) }) });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const stamp = (wall: number, mono = wall - T0): Stamp => ({ wall, mono });
  const change = (state: string, waitingFor: string | null = null): Change =>
    ({
      kind: "session",
      record: { sessionId: S1, projectId: "prj_A", state, waitingFor },
      session: {},
      event: "updated",
    }) as unknown as Change;
  const poll = (startedAt: number, previous: number | null): Signal => ({
    kind: "poll",
    rows: [],
    startedAt: stamp(startedAt),
    endedAt: stamp(startedAt + 100),
    previousStartedAt: previous === null ? null : stamp(previous),
  });
  const waitRows = () =>
    db
      .prepare("SELECT started_at, ended_at, origin, censored FROM metric_events WHERE name = ?")
      .all("session.wait");

  it("a poll-detected wait starts at the previous poll's start", () => {
    metrics.observe(poll(T0 + 4000, T0), [change("waiting", "input_needed")]);
    metrics.observe(poll(T0 + 8000, T0 + 4000), [change("working")]);
    expect(waitRows()).toEqual([
      { started_at: T0, ended_at: T0 + 4000, origin: "poll", censored: 0 },
    ]);
  });

  it("a wait cut by the loss of the session's machine is censored", () => {
    let away = false;
    metrics = new Metrics({
      db,
      log: createLogger({ dir: null, stderr: (l) => lines.push(l) }),
      away: () => away,
    });
    metrics.observe(poll(T0 + 4000, T0), [change("waiting", "permission_prompt")]);
    away = true;
    metrics.observe(poll(T0 + 8000, T0 + 4000), [change("asleep")]);
    expect(waitRows()).toEqual([
      { started_at: T0, ended_at: T0 + 4000, origin: "poll", censored: 1 },
    ]);
  });

  it("during a reconcile, its signals count from the reconcile start and defer closes", () => {
    metrics.observe(
      {
        kind: "hook",
        event: "PermissionRequest",
        meta: { hook_event_name: "PermissionRequest", session_id: S1, cwd: "/w/a" },
        fields: [],
        pid: 1,
        at: stamp(T0),
      },
      [change("waiting", "permission_prompt")],
    );
    const start = stamp(T0 + 60_000, 60_000);
    metrics.beginReconcile("wake", start);
    expect(metrics.originOf(poll(T0 + 60_010, T0))).toEqual({
      source: "reconcile",
      sourceAt: T0 + 60_000,
    });
    expect(metrics.originOf({ kind: "probe", alive: new Map(), at: stamp(T0 + 60_020) })).toEqual({
      source: "reconcile",
      sourceAt: T0 + 60_000,
    });
    metrics.observe(poll(T0 + 60_010, T0), [change("asleep")]);
    expect(waitRows()).toEqual([expect.objectContaining({ ended_at: null })]);
    metrics.closeWaits("wake", T0 + 60_300, () => false);
    metrics.finishReconcile("wake", start, stamp(T0 + 60_400, 60_350));
    expect(waitRows()).toEqual([
      { started_at: T0, ended_at: T0 + 60_300, origin: "hook:PermissionRequest", censored: 1 },
    ]);
    expect(
      db
        .prepare(
          "SELECT started_at, ended_at, detail, session_id FROM metric_events WHERE name = ?",
        )
        .all("core.reconcile"),
    ).toEqual([
      { started_at: T0 + 60_000, ended_at: T0 + 60_350, detail: "wake", session_id: null },
    ]);
    // After the reconcile, a poll is a poll again and an unsourced probe stays unsampled.
    expect(metrics.originOf(poll(T0 + 64_000, T0 + 60_010))).toEqual({
      source: "poll",
      sourceAt: T0 + 60_010,
    });
    expect(metrics.originOf({ kind: "probe", alive: new Map(), at: stamp(T0) })).toBeNull();
    expect(metrics.originOf({ kind: "sweep", at: stamp(T0) })).toBeNull();
    // A registry scan counts from its file event, else from the signal.
    const registry = { kind: "registry" as const, entries: [], swttch: "ok" as const };
    expect(
      metrics.originOf({ ...registry, at: stamp(T0 + 900), eventAt: stamp(T0 + 750) }),
    ).toEqual({ source: "registry", sourceAt: T0 + 750 });
    expect(metrics.originOf({ ...registry, at: stamp(T0 + 900) })).toEqual({
      source: "registry",
      sourceAt: T0 + 900,
    });
    expect(metrics.originOf({ kind: "historyHealth", ok: true, at: stamp(T0) })).toBeNull();
  });

  it("logs a store error by code and never throws into its caller", () => {
    db.exec("DROP INDEX metric_events_open");
    db.exec("ALTER TABLE metric_events RENAME TO metric_gone");
    expect(() => metrics.observe(poll(T0, null), [change("waiting", "x")])).not.toThrow();
    expect(() => metrics.finishReconcile("start", stamp(T0), stamp(T0 + 5))).not.toThrow();
    expect(lines.map((l) => JSON.parse(l).event)).toEqual([
      "metrics_wait_failed",
      "metrics_reconcile_failed",
    ]);
    expect(lines.join("")).not.toContain(S1);
  });
});
