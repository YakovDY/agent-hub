import { Session } from "@agent-hub/contract";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { createLogger } from "@agent-hub/core/internal/log";
import { beforeEach, describe, expect, it } from "vitest";
import {
  claudeRoster,
  type ClaudeRoster as Roster,
} from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import { type Change, mapStatus, snakeCase } from "./sessions.ts";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const OUTSIDE = "99999999-9999-4999-8999-999999999999";

interface Harness {
  roster: Roster;
  roots: Array<{ projectId: string; rootPath: string }>;
  dead: Set<number>;
  logLines: string[];
  clock: { wall: number; mono: number };
  poll(rows: AgentRow[], options?: { startMono?: number }): Change[];
  fail(): Change[];
  probe(alive: Record<number, boolean>): Change[];
  advance(ms: number): void;
}

function setup(): Harness {
  const roots = [
    { projectId: "prj_A", rootPath: "/w/a" },
    { projectId: "prj_B", rootPath: "/w/b" },
  ];
  const dead = new Set<number>();
  const logLines: string[] = [];
  const log = createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) });
  const roster = claudeRoster({
    roots: () => roots,
    isAlive: (pid) => !dead.has(pid),
    hookGraceMs: 1000,
    rosterWindowMs: 48 * HOUR,
    membership: new Membership({ realpath: (path) => path }),
    log,
  });
  const clock = { wall: T0, mono: 10_000 };
  const advance = (ms: number) => {
    clock.wall += ms;
    clock.mono += ms;
  };
  return {
    roster,
    roots,
    dead,
    logLines,
    clock,
    advance,
    poll(rows, options = {}) {
      const startMono = options.startMono ?? clock.mono;
      const signal = {
        kind: "poll" as const,
        rows,
        startedAt: { wall: clock.wall, mono: startMono },
        endedAt: { wall: clock.wall + 100, mono: clock.mono + 100 },
      };
      advance(200);
      return roster.apply(signal);
    },
    fail() {
      const at = { wall: clock.wall, mono: clock.mono };
      advance(200);
      return roster.apply({ kind: "pollFailed", startedAt: at, endedAt: at, reason: "timeout" });
    },
    probe(alive) {
      const map = new Map(Object.entries(alive).map(([pid, ok]) => [Number(pid), ok]));
      const changes = roster.apply({
        kind: "probe",
        alive: map,
        at: { wall: clock.wall, mono: clock.mono },
      });
      advance(10_000);
      return changes;
    },
  };
}

function row(extra: Partial<AgentRow> = {}): AgentRow {
  return {
    cwd: "/w/a",
    kind: "interactive",
    startedAt: T0 - 60_000,
    pid: 100,
    sessionId: S1,
    status: "idle",
    ...extra,
  } as AgentRow;
}

function sessionChanges(changes: Change[]) {
  return changes.flatMap((c) => (c.kind === "session" ? [c] : []));
}

function events(changes: Change[]): Array<[string, string]> {
  return sessionChanges(changes)
    .filter((c) => c.event !== "none")
    .map((c) => [c.event, c.session.sessionId]);
}

function only(changes: Change[]) {
  const list = sessionChanges(changes);
  expect(list).toHaveLength(1);
  const change = list[0];
  if (!change) throw new Error("no change");
  return change;
}

describe("roster reducer: poll path", () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  describe("P1 discovery and membership", () => {
    it("creates a session at a root from a live row: session.added with every field", () => {
      const change = only(h.poll([row({ name: "Fix the build" })]));
      expect(change.event).toBe("added");
      const session = Session.parse(change.session);
      expect(session).toEqual({
        sessionId: S1,
        projectId: "prj_A",
        title: null,
        hubTitle: null,
        cwd: "/w/a",
        relativeCwd: "",
        origin: "cli",
        holder: "none",
        state: "idle",
        stateSince: new Date(T0 + 100).toISOString(),
        waitingFor: null,
        activity: { kind: "idle", since: new Date(T0 + 100).toISOString(), tool: null },
        live: true,
        pid: 100,
        backgroundId: null,
        provider: "claude",
        backgroundState: null,
        startedAt: new Date(T0 - 60_000).toISOString(),
        lastActivityAt: new Date(T0 + 100).toISOString(),
        endReason: null,
        steer: {
          message: false,
          interrupt: false,
          continue: false,
          stop: false,
          takeOver: false,
          model: false,
          effort: false,
          settingsReason: "terminal_session",
          permissionMode: false,
          permissionModeReason: "terminal_session",
          reason: "terminal_session",
        },
        permissionMode: null,
        warning: null,
        attentionCount: 0,
        artifactCount: 0,
        subagentCounts: { running: 0, silent: 0, flagged: 0 },
        alert: null,
        alertAt: null,
        unseenTurnEndAt: null,
        lastTurnEndAt: null,
        toolErrorAt: null,
      });
      expect(change.record).toMatchObject({ kind: "interactive", firstSeenAt: T0 + 100 });
    });

    it("joins a subfolder to its root with relativeCwd", () => {
      const change = only(h.poll([row({ cwd: "/w/b/src/deep" })]));
      expect(change.session).toMatchObject({
        projectId: "prj_B",
        cwd: "/w/b/src/deep",
        relativeCwd: "src/deep",
      });
    });

    it("keeps projectId, cwd and relativeCwd fixed when a later row's cwd differs", () => {
      h.poll([row({ cwd: "/w/a/sub" })]);
      h.poll([row({ cwd: "/w/b", status: "busy" })]);
      const record = h.roster.entry(S1)?.record;
      expect(record).toMatchObject({
        projectId: "prj_A",
        cwd: "/w/a/sub",
        relativeCwd: "sub",
        state: "working",
      });
    });

    it("does not create a session whose PID is dead; a row without a PID passes", () => {
      h.dead.add(100);
      expect(h.poll([row()])).toEqual([]);
      expect(h.roster.size).toBe(0);
      const change = only(h.poll([row({ pid: undefined, sessionId: S2 })]));
      expect(change.session).toMatchObject({ sessionId: S2, pid: null, live: true });
    });

    it("sets origin background, background id and state for kind=background", () => {
      const change = only(
        h.poll([row({ kind: "background", id: "bg7", state: "working", status: "busy" })]),
      );
      expect(change.session).toMatchObject({
        origin: "background",
        backgroundId: "bg7",
        backgroundState: "working",
        state: "working",
        activity: { kind: "thinking", tool: null },
      });
    });

    it("never takes a title from the row name (FB-5)", () => {
      const change = only(h.poll([row({ name: "x".repeat(300) })]));
      expect(change.session.title).toBeNull();
      const other = only(h.poll([row({ sessionId: S2, name: "  " })]));
      expect(other.session.title).toBeNull();
    });

    it("drops rows outside every root without a trace: no session, change or log line", () => {
      const changes = h.poll([
        row({ sessionId: OUTSIDE, cwd: "/elsewhere/client", name: "secret", status: "weird" }),
        row({ sessionId: OUTSIDE, cwd: "/w/ab" }),
        row({ sessionId: undefined, cwd: "/w/a" }),
      ]);
      expect(changes).toEqual([]);
      expect(h.roster.size).toBe(0);
      expect(h.roster.unknownStatusCensus).toEqual([]);
      expect(h.logLines).toEqual([]);
      expect(h.roster.rosterSessions(h.clock.wall)).toEqual([]);
    });

    it("drops rows while no project is registered", () => {
      h.roots.length = 0;
      expect(h.poll([row()])).toEqual([]);
      expect(h.roster.size).toBe(0);
    });
  });

  describe("status map and P3–P8", () => {
    it("maps busy, waiting with snake_case waitingFor, and idle; updated carries the full object", () => {
      h.poll([row()]);
      h.advance(1000);
      let change = only(h.poll([row({ status: "busy" })]));
      expect(change.event).toBe("updated");
      expect(Session.parse(change.session)).toMatchObject({
        state: "working",
        waitingFor: null,
        activity: { kind: "thinking", tool: null },
      });
      change = only(h.poll([row({ status: "waiting", waitingFor: "permission prompt" })]));
      expect(change.session).toMatchObject({
        state: "waiting",
        waitingFor: "permission_prompt",
        activity: { kind: "calling_user", tool: null },
      });
      change = only(h.poll([row({ status: "idle" })]));
      expect(change.session).toMatchObject({ state: "idle", waitingFor: null });
    });

    it("moves stateSince and lastActivityAt on a state change only", () => {
      h.poll([row()]);
      const created = h.roster.entry(S1)?.record.stateSince;
      h.advance(5000);
      expect(h.poll([row()])).toEqual([]);
      expect(h.roster.entry(S1)?.record.stateSince).toBe(created);
      const at = h.clock.wall + 100;
      h.poll([row({ status: "busy" })]);
      expect(h.roster.entry(S1)?.record).toMatchObject({ stateSince: at, lastActivityAt: at });
    });

    it("P8: an unknown status gives idle at creation, changes nothing later, and is logged once", () => {
      const change = only(h.poll([row({ status: "pondering" })]));
      expect(change.session.state).toBe("idle");
      h.poll([row({ status: "busy" })]);
      expect(h.poll([row({ status: "pondering" })])).toEqual([]);
      expect(h.roster.entry(S1)?.record.state).toBe("working");
      expect(h.roster.unknownStatusCensus).toEqual(["pondering"]);
      const logged = h.logLines.filter((l) => l.includes("agents_status_unknown"));
      expect(logged).toHaveLength(1);
      expect(JSON.parse(logged[0] ?? "{}")).toMatchObject({ status: "pondering", level: "warn" });
    });

    it("P4/P5: pid, background fields follow the row, the name is no title, waitingFor refined", () => {
      h.poll([row({ status: "waiting", waitingFor: "permission prompt" })]);
      let change = only(h.poll([row({ status: "waiting", waitingFor: "input needed", pid: 101 })]));
      expect(change.event).toBe("updated");
      expect(change.session).toMatchObject({
        pid: 101,
        state: "waiting",
        waitingFor: "input_needed",
        title: null,
      });
      expect(h.poll([row({ status: "waiting", name: "First", pid: 101 })])).toEqual([]);
      change = only(h.poll([row({ status: "waiting", name: "Second", id: "bg", state: "done" })]));
      expect(change.session).toMatchObject({
        title: null,
        pid: 100,
        backgroundId: "bg",
        backgroundState: "done",
      });
      expect(h.poll([row({ status: "waiting", id: "bg", state: "done" })])).toEqual([]);
    });

    it("P4 sets an unknown origin as P1 would", () => {
      h.poll([row()]);
      const entry = h.roster.entry(S1);
      if (!entry) throw new Error("no entry");
      entry.record.origin = "unknown";
      h.poll([row({ kind: "background" })]);
      expect(entry.record.origin).toBe("background");
    });

    it("P6/P7: a poll that started within the hook grace never moves state; after it, it does", () => {
      h.poll([row()]);
      const entry = h.roster.entry(S1);
      if (!entry) throw new Error("no entry");
      entry.lastStateHookMono = h.clock.mono;
      const hook = h.clock.mono;
      expect(h.poll([row({ status: "busy" })], { startMono: hook + 999 })).toEqual([]);
      expect(entry.record.state).toBe("idle");
      const change = only(h.poll([row({ status: "busy" })], { startMono: hook + 1000 }));
      expect(change.session.state).toBe("working");
    });

    it("P3: a not-live session listed again revives with the new pid, its state and no endReason", () => {
      h.poll([row({ status: "busy" })]);
      h.poll([]);
      h.poll([]);
      const entry = h.roster.entry(S1);
      if (!entry) throw new Error("no entry");
      expect(entry.record).toMatchObject({ live: false, state: "asleep" });
      entry.record.endReason = "other";
      const change = only(h.poll([row({ pid: 222, status: "busy", startedAt: T0 })]));
      expect(change.event).toBe("updated");
      expect(change.session).toMatchObject({
        live: true,
        pid: 222,
        state: "working",
        endReason: null,
        startedAt: new Date(T0).toISOString(),
      });
    });

    it("P3: an unknown status revives as idle; a revival from outside the window is added", () => {
      h.poll([row()]);
      h.poll([]);
      h.poll([]);
      h.advance(49 * HOUR);
      expect(h.roster.rosterSessions(h.clock.wall)).toEqual([]);
      const change = only(h.poll([row({ status: "mystery" })]));
      expect(change.event).toBe("added");
      expect(change.session).toMatchObject({ live: true, state: "idle" });
    });

    it("P2: rows of a tombstoned PID are ignored; another PID revives", () => {
      h.poll([row()]);
      h.poll([]);
      h.poll([]);
      const entry = h.roster.entry(S1);
      if (!entry) throw new Error("no entry");
      entry.tombstone = { pid: 100, untilMono: h.clock.mono + 10_000 };
      expect(h.poll([row({ pid: 100, status: "busy" })])).toEqual([]);
      expect(entry.record.live).toBe(false);
      const change = only(h.poll([row({ pid: 300 })]));
      expect(change.session).toMatchObject({ live: true, pid: 300 });
      expect(entry.tombstone).toBeNull();
    });

    it("P2 ends when the tombstone expires", () => {
      h.poll([row()]);
      h.poll([]);
      h.poll([]);
      const entry = h.roster.entry(S1);
      if (!entry) throw new Error("no entry");
      entry.tombstone = { pid: 100, untilMono: h.clock.mono + 1_000 };
      h.advance(2_000);
      expect(only(h.poll([row({ pid: 100 })])).session.live).toBe(true);
    });

    it("P9: of two rows with one sessionId the latest startedAt wins, with a warning by id", () => {
      const change = only(
        h.poll([
          row({ pid: 1, startedAt: T0 - 5000, status: "busy" }),
          row({ pid: 2, startedAt: T0 - 1000, status: "idle" }),
          row({ pid: 3, startedAt: T0 - 9000, status: "busy" }),
        ]),
      );
      expect(change.session).toMatchObject({ pid: 2, state: "idle" });
      const warned = h.logLines.filter((l) => l.includes("agents_row_duplicate"));
      expect(warned).toHaveLength(1);
      expect(JSON.parse(warned[0] ?? "{}")).toMatchObject({ sessionId: S1 });
      expect(warned[0]).not.toContain("/w/a");
    });
  });

  describe("X1 and X2", () => {
    it("X1: the first miss only counts; the second makes it asleep on the same row", () => {
      h.poll([row({ status: "busy" })]);
      expect(h.poll([])).toEqual([]);
      expect(h.roster.entry(S1)?.missCount).toBe(1);
      const change = only(h.poll([]));
      expect(change.event).toBe("updated");
      expect(change.session).toMatchObject({
        sessionId: S1,
        live: false,
        state: "asleep",
        activity: { kind: "sleeping", tool: null },
      });
      expect(h.roster.size).toBe(1);
    });

    it("X1: a listing resets the miss count", () => {
      h.poll([row()]);
      h.poll([]);
      h.poll([row()]);
      expect(h.roster.entry(S1)?.missCount).toBe(0);
      expect(h.poll([])).toEqual([]);
    });

    it("X1: one miss with a dead PID is enough", () => {
      h.poll([row()]);
      h.dead.add(100);
      expect(only(h.poll([])).session).toMatchObject({ live: false, state: "asleep" });
    });

    it("X1: ended when endReason is clear, logout or prompt_input_exit; asleep for other", () => {
      for (const [reason, state] of [
        ["clear", "ended"],
        ["logout", "ended"],
        ["prompt_input_exit", "ended"],
        ["other", "asleep"],
        ["resume", "asleep"],
      ] as const) {
        const local = setup();
        local.poll([row()]);
        const entry = local.roster.entry(S1);
        if (!entry) throw new Error("no entry");
        entry.record.endReason = reason;
        local.dead.add(100);
        const change = only(local.poll([]));
        expect([reason, change.session.state, change.session.activity.kind]).toEqual([
          reason,
          state,
          state === "ended" ? "idle" : "sleeping",
        ]);
      }
    });

    it("X1: failed polls never count", () => {
      h.poll([row()]);
      h.poll([]);
      h.fail();
      h.fail();
      h.fail();
      expect(h.roster.entry(S1)?.record.live).toBe(true);
      expect(only(h.poll([])).session.live).toBe(false);
    });

    it("X1: a poll that started before the last state hook does not count", () => {
      h.poll([row()]);
      const entry = h.roster.entry(S1);
      if (!entry) throw new Error("no entry");
      entry.lastStateHookMono = h.clock.mono + 50;
      h.dead.add(100);
      expect(h.poll([])).toEqual([]);
      expect(entry.missCount).toBe(0);
    });

    it("X2: while polls fail, two dead probe ticks in a row make it not live; alive resets", () => {
      h.poll([row({ status: "busy" })]);
      h.fail();
      expect(h.roster.health.agentsPoll).toBe("ok");
      h.fail();
      expect(h.roster.health.agentsPoll).toBe("failing");
      expect(h.probe({ 100: false })).toEqual([]);
      expect(h.probe({ 100: true })).toEqual([]);
      expect(h.probe({ 100: false })).toEqual([]);
      const change = only(h.probe({ 100: false }));
      expect(change.session).toMatchObject({ live: false, state: "asleep" });
    });

    it("X2: dead probe ticks do nothing while polls succeed", () => {
      h.poll([row()]);
      expect(h.probe({ 100: false })).toEqual([]);
      expect(h.probe({ 100: false })).toEqual([]);
      expect(h.roster.entry(S1)?.record.live).toBe(true);
    });
  });

  describe("health", () => {
    it("fails after two failed polls in a row and recovers on the next success", () => {
      expect(h.fail()).toEqual([]);
      const failing = h.fail();
      expect(failing).toEqual([
        { kind: "health", health: expect.objectContaining({ agentsPoll: "failing" }) },
      ]);
      expect(h.fail()).toEqual([]);
      const start = h.clock.wall;
      const ok = h.poll([]);
      expect(ok).toEqual([
        {
          kind: "health",
          health: {
            agentsPoll: "ok",
            swttch: "absent",
            history: "ok",
            lastPollAt: new Date(start).toISOString(),
            lastHookAt: null,
          },
        },
      ]);
    });

    it("a success between failures resets the count; lastPollAt refreshes silently", () => {
      h.fail();
      const start = h.clock.wall;
      expect(h.poll([])).toEqual([]);
      expect(h.roster.health.lastPollAt).toBe(new Date(start).toISOString());
      expect(h.fail()).toEqual([]);
      expect(h.roster.health.agentsPoll).toBe("ok");
    });
  });

  describe("roster, events and helpers", () => {
    it("lists roster sessions newest first; aged-out and removed ones are not listed", () => {
      h.poll([row(), row({ sessionId: S2, cwd: "/w/b" })]);
      h.advance(1000);
      h.poll([row(), row({ sessionId: S2, cwd: "/w/b", status: "busy" })]);
      expect(h.roster.rosterSessions(h.clock.wall).map((s) => s.sessionId)).toEqual([S2, S1]);
      const entry = h.roster.entry(S2);
      if (!entry) throw new Error("no entry");
      entry.record.removedAt = h.clock.wall;
      expect(h.roster.rosterSessions(h.clock.wall).map((s) => s.sessionId)).toEqual([S1]);
      // A removed session is written through but never evented (working → idle is not R1).
      const change = only(h.poll([row(), row({ sessionId: S2, cwd: "/w/b", status: "idle" })]));
      expect(change.event).toBe("none");
      expect(change.record.state).toBe("idle");
    });

    it("emits added for new sessions and updated only when the wire object changed", () => {
      expect(events(h.poll([row(), row({ sessionId: S2, cwd: "/w/b" })]))).toEqual([
        ["added", S1],
        ["added", S2],
      ]);
      expect(events(h.poll([row(), row({ sessionId: S2, cwd: "/w/b", status: "busy" })]))).toEqual([
        ["updated", S2],
      ]);
    });

    it("forgets a removed project's sessions; known sessions bypass membership until then", () => {
      h.poll([row({ cwd: "/w/b" })]);
      h.roots.splice(1, 1);
      expect(only(h.poll([row({ cwd: "/w/b", status: "busy" })])).session.state).toBe("working");
      h.roster.forgetProject("prj_B");
      expect(h.roster.size).toBe(0);
      expect(h.poll([row({ cwd: "/w/b" })])).toEqual([]);
      expect(h.roster.size).toBe(0);
    });

    it("anyBusy and livePids follow live sessions", () => {
      h.poll([row({ pid: 5 }), row({ sessionId: S2, pid: 6 })]);
      expect(h.roster.anyBusy()).toBe(false);
      expect(h.roster.livePids().sort()).toEqual([5, 6]);
      h.poll([row({ pid: 5, status: "waiting" }), row({ sessionId: S2, pid: 6 })]);
      expect(h.roster.anyBusy()).toBe(true);
      h.dead.add(5);
      h.poll([row({ sessionId: S2, pid: 6 })]);
      expect(h.roster.anyBusy()).toBe(false);
      expect(h.roster.livePids()).toEqual([6]);
    });

    it("loads stored records with fresh memory-only fields", () => {
      h.poll([row()]);
      const record = h.roster.entry(S1)?.record;
      if (!record) throw new Error("no record");
      const other = setup();
      other.roster.load([{ ...record, live: true }], other.clock.wall);
      expect(other.roster.entry(S1)).toMatchObject({
        missCount: 0,
        probeDeadCount: 0,
        tombstone: null,
        lastStateHookMono: Number.NEGATIVE_INFINITY,
      });
      expect(other.poll([row()])).toEqual([]);
    });
  });
});

describe("mapStatus and snakeCase", () => {
  it("maps the three known values and nothing else", () => {
    expect(mapStatus("busy", "x")).toEqual({ state: "working", waitingFor: null });
    expect(mapStatus("waiting", "sandbox request")).toEqual({
      state: "waiting",
      waitingFor: "sandbox_request",
    });
    expect(mapStatus("waiting", undefined)).toEqual({ state: "waiting", waitingFor: null });
    expect(mapStatus("idle", null)).toEqual({ state: "idle", waitingFor: null });
    expect(mapStatus("Busy", null)).toBeNull();
    expect(mapStatus(undefined, null)).toBeNull();
  });

  it("snake-cases spaces, dashes and camelCase", () => {
    expect(snakeCase("permission prompt")).toBe("permission_prompt");
    expect(snakeCase("dialog-open")).toBe("dialog_open");
    expect(snakeCase("workerRequest")).toBe("worker_request");
    expect(snakeCase("  ")).toBeNull();
  });
});
