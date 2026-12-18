/**
 * Story 1.9 in the reducer: `remove`, row R1 on the hook and poll paths, the roster window at
 * load, the sweep (`aged_out` once, memory prune past `historyDays`), unchanged poll
 * rows keeping `lastActivityAt`, and `health.history`.
 */

import { Membership } from "@agent-hub/core/internal/domain/membership";
import { createLogger } from "@agent-hub/core/internal/log";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import { beforeEach, describe, expect, it } from "vitest";
import {
  claudeRoster,
  type ClaudeRoster as Roster,
} from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import type { HookEventName, HookMeta } from "./hook-ingress/meta.ts";
import type { Change } from "./sessions.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const PID = 4242;
const NEW_PID = 5151;
const DEAD_PID = 6666;

interface Harness {
  roster: Roster;
  dead: Set<number>;
  logLines: string[];
  clock: { wall: number; mono: number };
  advance(ms: number): void;
  hook(
    event: HookEventName,
    meta?: Partial<HookMeta>,
    options?: { pid?: number | null; sessionId?: string },
  ): Change[];
  poll(rows: AgentRow[]): Change[];
  sweep(): Change[];
  record(sessionId?: string): SessionRecord;
}

function setup(): Harness {
  const dead = new Set<number>([DEAD_PID]);
  const logLines: string[] = [];
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a", sleepSweepMs: 2 * HOUR }],
    isAlive: (pid) => !dead.has(pid),
    hookGraceMs: 1000,
    rosterWindowMs: 48 * HOUR,
    historyMs: 90 * DAY,
    membership: new Membership({ realpath: (path) => path }),
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
  });
  const clock = { wall: T0, mono: 10_000 };
  const advance = (ms: number) => {
    clock.wall += ms;
    clock.mono += ms;
  };
  roster.load([], clock.wall);
  return {
    roster,
    dead,
    logLines,
    clock,
    advance,
    hook(event, meta = {}, options = {}) {
      const full: HookMeta = {
        hook_event_name: event,
        session_id: options.sessionId ?? S1,
        cwd: "/w/a",
        ...meta,
      };
      const changes = roster.apply({
        kind: "hook",
        event,
        meta: full,
        fields: Object.keys(full),
        pid: options.pid === undefined ? PID : options.pid,
        at: { wall: clock.wall, mono: clock.mono },
      });
      advance(10);
      return changes;
    },
    poll(rows) {
      const changes = roster.apply({
        kind: "poll",
        rows,
        startedAt: { wall: clock.wall, mono: clock.mono },
        endedAt: { wall: clock.wall + 100, mono: clock.mono + 100 },
      });
      advance(200);
      return changes;
    },
    sweep() {
      return roster.apply({ kind: "sweep", at: { wall: clock.wall, mono: clock.mono } });
    },
    record(sessionId = S1) {
      const entry = roster.entry(sessionId);
      if (!entry) throw new Error("no session");
      return entry.record;
    },
  };
}

function row(extra: Partial<AgentRow> = {}): AgentRow {
  return {
    cwd: "/w/a",
    kind: "interactive",
    startedAt: T0 - 60_000,
    pid: PID,
    sessionId: S1,
    status: "idle",
    ...extra,
  } as AgentRow;
}

/** Session events (`added`/`updated`) and roster removals, in order. */
function events(changes: Change[]): Array<[string, string]> {
  return changes.flatMap((change): Array<[string, string]> => {
    if (change.kind === "session" && change.event !== "none") {
      return [[change.event, change.session.sessionId]];
    }
    if (change.kind === "removed") return [[`removed:${change.reason}`, change.sessionId]];
    return [];
  });
}

function stored(overrides: Partial<SessionRecord>): SessionRecord {
  return {
    sessionId: S1,
    projectId: "prj_A",
    cwd: "/w/a",
    relativeCwd: "",
    title: null,
    origin: "cli",
    kind: "interactive",
    state: "asleep",
    stateSince: T0,
    waitingFor: null,
    activityKind: "sleeping",
    activitySince: T0,
    currentTool: null,
    live: false,
    pid: DEAD_PID,
    backgroundId: null,
    provider: "claude",
    backgroundState: null,
    holder: "none",
    endReason: null,
    removedAt: null,
    firstSeenAt: T0,
    startedAt: T0,
    lastActivityAt: T0,
    lastHookAt: null,
    alert: null,
    alertAt: null,
    lastTurnEndAt: null,
    seenTurnEndAt: null,
    prompted: true,
    warning: null,
    updatedAt: T0,
    ...overrides,
  };
}

describe("roster: remove and row R1 (story 1.9)", () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  describe("remove", () => {
    it("flags an idle live session: removed from the roster, process untouched", () => {
      h.hook("SessionStart");
      const result = h.roster.remove(S1, h.clock.wall);
      expect(result).toMatchObject({ wasInRoster: true, previousRemovedAt: null });
      if (typeof result === "string") throw new Error(result);
      expect(result.record).toMatchObject({ removedAt: h.clock.wall, live: true, pid: PID });
      expect(h.roster.rosterSessions(h.clock.wall)).toEqual([]);
    });

    it("flags asleep and ended sessions", () => {
      h.roster.load(
        [
          stored({ sessionId: S1, state: "asleep" }),
          stored({ sessionId: S2, state: "ended", endReason: "clear" }),
        ],
        T0,
      );
      for (const id of [S1, S2]) {
        expect(h.roster.remove(id, T0 + 5)).toMatchObject({ wasInRoster: true });
        expect(h.record(id).removedAt).toBe(T0 + 5);
      }
    });

    it("refuses working and waiting sessions and unknown ids; nothing changes", () => {
      h.hook("SessionStart");
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      expect(h.roster.remove(S1, h.clock.wall)).toBe("active");
      h.hook("PermissionRequest", { tool_name: "Bash" });
      expect(h.record().state).toBe("waiting");
      expect(h.roster.remove(S1, h.clock.wall)).toBe("active");
      expect(h.record().removedAt).toBeNull();
      expect(h.roster.remove("nope", h.clock.wall)).toBe("not_found");
    });

    it("a second removal keeps the first time; an aged-out one was not in the roster", () => {
      h.roster.load([stored({ lastActivityAt: T0 - 49 * HOUR })], T0);
      expect(h.roster.remove(S1, T0)).toMatchObject({ wasInRoster: false });
      expect(h.roster.remove(S1, T0 + 99)).toMatchObject({
        wasInRoster: false,
        previousRemovedAt: T0,
      });
      expect(h.record().removedAt).toBe(T0);
      h.roster.restoreRemovedAt(S1, null);
      expect(h.record().removedAt).toBeNull();
    });
  });

  describe("removed stays off", () => {
    it("polls listing the live idle session, or not listing it, bring nothing back", () => {
      h.poll([row()]);
      h.roster.remove(S1, h.clock.wall);
      expect(events(h.poll([row()]))).toEqual([]);
      expect(events(h.poll([row()]))).toEqual([]);
      h.dead.add(PID);
      const gone = h.poll([]);
      expect(events(gone)).toEqual([]);
      expect(h.record()).toMatchObject({ live: false, state: "asleep" });
      expect(h.record().removedAt).not.toBeNull();
      expect(events(h.poll([]))).toEqual([]);
      expect(h.roster.rosterSessions(h.clock.wall)).toEqual([]);
    });

    it("a late hook of the gone process (H4) does not bring it back", () => {
      h.roster.load([stored({ removedAt: T0 })], T0);
      expect(events(h.hook("Stop", {}, { pid: DEAD_PID }))).toEqual([]);
      expect(h.record().removedAt).toBe(T0);
    });

    it("stays removed after a restart (load)", () => {
      h.poll([row()]);
      h.roster.remove(S1, h.clock.wall);
      const record = { ...h.record() };
      const other = setup();
      other.roster.load([record], other.clock.wall);
      expect(other.roster.rosterSessions(other.clock.wall)).toEqual([]);
      expect(events(other.poll([row()]))).toEqual([]);
    });
  });

  describe("restore (FB-90)", () => {
    it("clears a removal of a live session; later polls and hooks of the plugin do not bring it back", () => {
      h.poll([row()]);
      h.roster.remove(S1, h.clock.wall);
      const result = h.roster.restore(S1, h.clock.wall);
      expect(result).toMatchObject({ changed: true });
      expect(h.record().removedAt).toBeNull();
      expect(h.roster.rosterSessions(h.clock.wall).map((s) => s.sessionId)).toEqual([S1]);
      expect(events(h.poll([row()]))).toEqual([]);
      h.hook("Stop", {}, { pid: PID });
      expect(h.record().removedAt).toBeNull();
      // The process ends: the session rests asleep and stays in the roster.
      h.dead.add(PID);
      h.poll([]);
      expect(h.record()).toMatchObject({ removedAt: null, live: false, state: "asleep" });
      expect(h.roster.rosterSessions(h.clock.wall).map((s) => s.sessionId)).toEqual([S1]);
    });

    it("an asleep session past the window gets its clocks from the restore; idempotent; unknown", () => {
      h.roster.load([stored({ lastActivityAt: T0 - 60 * HOUR, removedAt: T0 - 59 * HOUR })], T0);
      expect(h.roster.rosterSessions(T0)).toEqual([]);
      const result = h.roster.restore(S1, T0);
      expect(result).toMatchObject({ changed: true });
      const core = () => h.roster.store.entry(S1)?.record;
      expect(core()).toMatchObject({ removedAt: null, lastActivityAt: T0, stateSince: T0 });
      expect(h.roster.rosterSessions(T0).map((s) => s.sessionId)).toEqual([S1]);
      expect(h.roster.restore(S1, T0 + 5)).toMatchObject({ changed: false });
      expect(core()?.lastActivityAt).toBe(T0);
      expect(h.roster.restore("nope", T0)).toBe("not_found");
      if (typeof result === "string") throw new Error(result);
      h.roster.undoRestore(S1, result.previous);
      expect(core()).toMatchObject({ removedAt: T0 - 59 * HOUR, lastActivityAt: T0 - 60 * HOUR });
    });
  });

  describe("restore survives a later start and end with no work (FB-90 review)", () => {
    const core = () => h.roster.store.entry(S1)?.record;
    /** Nothing is flagged by the project's sleep sweep a minute later; the session is in the roster. */
    function stillShown(): void {
      expect(core()?.removedAt).toBeNull();
      expect(h.roster.rosterSessions(h.clock.wall).map((x) => x.sessionId)).toEqual([S1]);
      expect(h.roster.sweepAsleep(h.clock.wall + 60_000, () => 0)).toEqual([]);
    }
    function startAndEnd(): void {
      h.hook("SessionStart", { source: "resume" }, { pid: NEW_PID });
      h.advance(2000);
      h.hook("SessionEnd", { reason: "other" }, { pid: NEW_PID });
    }

    it("A: an old asleep session, restored, then opened and closed in an IDE", () => {
      h.roster.load([stored({ lastActivityAt: T0 - 60 * HOUR, removedAt: T0 - 59 * HOUR })], T0);
      h.roster.restore(S1, T0);
      startAndEnd();
      stillShown();
    });

    it("B: a removed live session that never worked, restored, then its process ends", () => {
      h.roster.load([stored({ lastActivityAt: T0 - 60 * HOUR, removedAt: T0 - 59 * HOUR })], T0);
      h.hook("SessionStart", { source: "resume" }, { pid: NEW_PID });
      expect(core()).toMatchObject({ live: true });
      expect(core()?.removedAt).not.toBeNull();
      h.roster.restore(S1, h.clock.wall);
      h.hook("SessionEnd", { reason: "other" }, { pid: NEW_PID });
      stillShown();
    });

    it("C: inside the window the old stateSince does not let the sleep sweep take it again", () => {
      h.roster.load(
        [
          stored({
            lastActivityAt: T0 - HOUR,
            stateSince: T0 - 3 * HOUR,
            removedAt: T0 - 30 * 60_000,
          }),
        ],
        T0,
      );
      h.roster.restore(S1, T0);
      startAndEnd();
      stillShown();
    });

    it("D: first seen through a resume start, removed, restored, then the process ends", () => {
      h.hook("SessionStart", { source: "resume" }, { pid: NEW_PID });
      expect(h.roster.remove(S1, h.clock.wall)).toMatchObject({ previousRemovedAt: null });
      h.roster.restore(S1, h.clock.wall);
      h.hook("SessionEnd", { reason: "other" }, { pid: NEW_PID });
      stillShown();
    });

    it("a resent item carrying an old removed: true does not undo the restore", () => {
      h.roster.load([stored({ lastActivityAt: T0 - HOUR, removedAt: T0 - 1000 })], T0);
      h.roster.restore(S1, T0);
      h.roster.store.applyBatch(
        "claude",
        [
          {
            kind: "upsert",
            sessionId: S1,
            data: { removed: true, lastActivityAt: T0 - 5 * HOUR, stateSince: T0 - 5 * HOUR },
          },
        ],
        { wall: T0 + 10, mono: 10 },
      );
      stillShown();
      expect(core()?.lastActivityAt).toBeGreaterThanOrEqual(T0);
    });

    it("the plugin's older never-prompted flag does not set prompted back after a restore", () => {
      h.roster.load(
        [stored({ prompted: false, lastActivityAt: T0 - HOUR, removedAt: T0 - 1000 })],
        T0,
      );
      h.roster.restore(S1, T0);
      expect(core()?.prompted).toBeNull();
      h.roster.store.applyBatch(
        "claude",
        [{ kind: "upsert", sessionId: S1, data: { prompted: false } }],
        { wall: T0 + 10, mono: 10 },
      );
      expect(core()?.prompted).toBeNull();
    });

    it("the user's next remove clears the guard: a later ghost signal may flag it", () => {
      h.roster.load([stored({ lastActivityAt: T0 - HOUR })], T0);
      h.roster.restore(S1, T0);
      h.roster.remove(S1, T0 + 5);
      expect(h.roster.rosterSessions(T0 + 6)).toEqual([]);
      h.roster.restore(S1, T0 + 7);
      expect(h.roster.rosterSessions(T0 + 8)).toHaveLength(1);
    });
  });

  describe("R1: not live → live: a start keeps a removal, work clears it and sends session.added", () => {
    it("H1 SessionStart of a resumed session keeps the removal until it works (FB-88 follow-up)", () => {
      h.roster.load([stored({ removedAt: T0 })], T0);
      const changes = h.hook("SessionStart", { source: "resume" }, { pid: NEW_PID });
      expect(events(changes)).toEqual([]);
      expect(h.record()).toMatchObject({ removedAt: T0, live: true, pid: NEW_PID });
    });

    it("H5 any hook with a live PID", () => {
      h.roster.load([stored({ removedAt: T0 })], T0);
      const changes = h.hook("UserPromptSubmit", { prompt_id: "p9" }, { pid: NEW_PID });
      expect(events(changes)).toEqual([["added", S1]]);
      expect(h.record()).toMatchObject({ removedAt: null, live: true, state: "working" });
    });

    it("P3 an idle poll row keeps the removal; a busy one lists it again (FB-88 follow-up)", () => {
      h.roster.load([stored({ removedAt: T0, state: "ended", endReason: "clear" })], T0);
      const changes = h.poll([row({ pid: NEW_PID, status: "idle" })]);
      expect(events(changes)).toEqual([]);
      expect(h.record()).toMatchObject({ removedAt: T0, live: true, state: "idle" });
      expect(events(h.poll([row({ pid: NEW_PID, status: "busy" })]))).toEqual([["added", S1]]);
      expect(h.record()).toMatchObject({ removedAt: null, state: "working" });
    });
  });

  describe("R1: a removed resting session starts work", () => {
    function removedIdle(): void {
      h.hook("SessionStart");
      h.roster.remove(S1, h.clock.wall);
    }

    it("H6 UserPromptSubmit", () => {
      removedIdle();
      expect(events(h.hook("UserPromptSubmit", { prompt_id: "p1" }))).toEqual([["added", S1]]);
      expect(h.record().removedAt).toBeNull();
    });

    it("H7 PreToolUse from idle", () => {
      removedIdle();
      expect(
        events(h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "t1", prompt_id: "p1" })),
      ).toEqual([["added", S1]]);
      expect(h.record()).toMatchObject({ removedAt: null, state: "working" });
    });

    it("H10 PermissionRequest", () => {
      removedIdle();
      expect(events(h.hook("PermissionRequest", { tool_name: "Bash" }))).toEqual([["added", S1]]);
      expect(h.record()).toMatchObject({ removedAt: null, state: "waiting" });
    });

    it("H11 Notification(permission_prompt)", () => {
      removedIdle();
      expect(events(h.hook("Notification", { notification_type: "permission_prompt" }))).toEqual([
        ["added", S1],
      ]);
      expect(h.record()).toMatchObject({ removedAt: null, state: "waiting" });
    });

    it("P6 a busy poll row after the hook grace", () => {
      removedIdle();
      h.advance(2000);
      expect(events(h.poll([row({ status: "busy" })]))).toEqual([["added", S1]]);
      expect(h.record()).toMatchObject({ removedAt: null, state: "working" });
    });

    it("hooks that keep it idle do not clear it (H12, H14, H2)", () => {
      removedIdle();
      expect(events(h.hook("Notification", { notification_type: "idle_prompt" }))).toEqual([]);
      expect(events(h.hook("Stop", { prompt_id: "p0" }))).toEqual([]);
      expect(events(h.hook("SessionStart", { source: "compact" }))).toEqual([]);
      expect(h.record().removedAt).not.toBeNull();
    });
  });
});

describe("roster window and sweep (story 1.9)", () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it("at load: a not-live session 49 h old is out; a live one idle for 49 h is in", () => {
    h.roster.load(
      [
        stored({ sessionId: S1, lastActivityAt: T0 - 49 * HOUR }),
        stored({
          sessionId: S2,
          live: true,
          state: "idle",
          pid: PID,
          lastActivityAt: T0 - 49 * HOUR,
        }),
      ],
      T0,
    );
    expect(h.roster.rosterSessions(T0).map((s) => s.sessionId)).toEqual([S2]);
    // Already outside at load: no aged_out event later.
    expect(events(h.sweep())).toEqual([]);
  });

  it("the sweep emits aged_out once for a session that left the window since the last sweep", () => {
    h.roster.load(
      [
        stored({ sessionId: S1, lastActivityAt: T0 - 47 * HOUR }),
        stored({
          sessionId: S2,
          live: true,
          state: "idle",
          pid: PID,
          lastActivityAt: T0 - 47 * HOUR,
        }),
      ],
      T0,
    );
    h.advance(HOUR);
    expect(events(h.sweep())).toEqual([]);
    h.advance(HOUR);
    expect(events(h.sweep())).toEqual([["removed:aged_out", S1]]);
    const removal = h.sweep();
    expect(events(removal)).toEqual([]);
    // The row stays stored and in memory (history); the live one never ages out.
    expect(h.roster.entry(S1)).toBeDefined();
    expect(h.roster.rosterSessions(h.clock.wall).map((s) => s.sessionId)).toEqual([S2]);
    expect(h.logLines.some((l) => l.includes('"roster_swept"') && l.includes('"agedOut":1'))).toBe(
      true,
    );
  });

  it("aged_out carries the project; removed sessions never age out", () => {
    h.roster.load(
      [
        stored({ sessionId: S1, lastActivityAt: T0 - 47.5 * HOUR }),
        stored({ sessionId: S2, lastActivityAt: T0 - 47.5 * HOUR, removedAt: T0 - HOUR }),
      ],
      T0,
    );
    h.advance(HOUR);
    const changes = h.sweep();
    expect(changes).toEqual([
      { kind: "removed", sessionId: S1, projectId: "prj_A", reason: "aged_out" },
    ]);
  });

  it("unchanged poll rows do not move lastActivityAt", () => {
    h.poll([row()]);
    const before = h.record().lastActivityAt;
    h.advance(HOUR);
    expect(h.poll([row()])).toEqual([]);
    h.advance(HOUR);
    h.poll([row({ name: "renamed" })]);
    expect(h.record().lastActivityAt).toBe(before);
  });

  it("a windowed-out session returns through session.added on a hook or a state change", () => {
    h.roster.load(
      [
        stored({ sessionId: S1, lastActivityAt: T0 - 50 * HOUR }),
        stored({
          sessionId: S2,
          live: true,
          state: "idle",
          pid: PID,
          lastActivityAt: T0 - 50 * HOUR,
        }),
      ],
      T0,
    );
    // A late hook of a dead process still marks activity (H4): back in the window.
    expect(events(h.hook("Stop", {}, { pid: DEAD_PID }))).toEqual([["added", S1]]);
    // The live one was always in the roster; its state change is an update.
    expect(events(h.poll([row({ sessionId: S2, status: "busy" })]))).toEqual([["updated", S2]]);
  });

  it("an aged-out session revived by a poll row is added", () => {
    h.roster.load([stored({ lastActivityAt: T0 - 50 * HOUR })], T0);
    expect(events(h.poll([row({ pid: NEW_PID })]))).toEqual([["added", S1]]);
  });

  it("the sweep drops not-live sessions older than historyDays from memory, like retention", () => {
    h.roster.load(
      [
        stored({ sessionId: S1, lastActivityAt: T0 - 91 * DAY }),
        stored({
          sessionId: S2,
          live: true,
          state: "idle",
          pid: PID,
          lastActivityAt: T0 - 91 * DAY,
        }),
        stored({ sessionId: "s-young", lastActivityAt: T0 - 89 * DAY }),
      ],
      T0,
    );
    expect(events(h.sweep())).toEqual([]);
    expect(h.roster.entry(S1)).toBeUndefined();
    expect(h.roster.entry(S2)).toBeDefined();
    expect(h.roster.entry("s-young")).toBeDefined();
    expect(h.logLines.some((l) => l.includes('"pruned":1'))).toBe(true);
  });
});

describe("health.history (story 1.9)", () => {
  it("flips once per change and shows in the health getter", () => {
    const h = setup();
    const at = { wall: T0, mono: 1 };
    expect(h.roster.health.history).toBe("ok");
    expect(h.roster.apply({ kind: "historyHealth", ok: true, at })).toEqual([]);
    const failing = h.roster.apply({ kind: "historyHealth", ok: false, at });
    expect(failing).toEqual([
      { kind: "health", health: { ...h.roster.health, history: "failing" } },
    ]);
    expect(h.roster.apply({ kind: "historyHealth", ok: false, at })).toEqual([]);
    const ok = h.roster.apply({ kind: "historyHealth", ok: true, at });
    expect(ok).toEqual([{ kind: "health", health: { ...h.roster.health, history: "ok" } }]);
  });
});

describe("roster.removeAsleep (FB-13)", () => {
  const S3 = "33333333-3333-4333-8333-333333333333";
  const S4 = "44444444-4444-4444-8444-444444444444";
  const S5 = "55555555-5555-4555-8555-555555555555";
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it("flags only not-live asleep/ended sessions of the project, in or out of the window", () => {
    h.roster.load(
      [
        stored({ sessionId: S1, lastActivityAt: T0 - HOUR }),
        stored({ sessionId: S2, state: "ended", lastActivityAt: T0 - HOUR }),
        stored({ sessionId: S3, live: true, state: "idle", pid: PID }),
        stored({ sessionId: S4, removedAt: T0 - 1000 }),
        stored({ sessionId: S5, lastActivityAt: T0 - 60 * HOUR }),
        stored({ sessionId: "other", projectId: "prj_B", lastActivityAt: T0 - HOUR }),
      ],
      T0,
    );
    h.sweep();
    const flagged = h.roster.removeAsleep("prj_A", T0);
    expect(flagged.map((f) => [f.record.sessionId, f.visible]).sort()).toEqual([
      [S1, true],
      [S2, true],
      [S5, false],
    ]);
    expect(h.record(S1).removedAt).toBe(T0);
    expect(h.record(S4).removedAt).toBe(T0 - 1000);
    expect(h.record(S3).removedAt).toBeNull();
    expect(h.record("other").removedAt).toBeNull();
    expect(h.roster.removeAsleep("prj_A", T0)).toEqual([]);
  });

  it("a removed session that wakes returns with session.added (R1)", () => {
    h.roster.load([stored({ sessionId: S1, lastActivityAt: T0 - HOUR })], T0);
    h.roster.removeAsleep("prj_A", T0);
    expect(h.roster.rosterSessions(T0)).toEqual([]);
    const changes = h.hook("UserPromptSubmit");
    expect(events(changes)).toEqual([["added", S1]]);
    expect(h.record().removedAt).toBeNull();
  });
});
