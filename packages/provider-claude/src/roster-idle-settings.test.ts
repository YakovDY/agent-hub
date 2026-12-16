/**
 * FB-50 in the reducer: ignored folders at every admission point (hook, poll row, plugin
 * report, hub-launched host), a changed list hiding and unhiding sessions, and the asleep
 * auto-sweep (time, unseen turn end, open request, never) with an injected clock.
 */
import { ProviderReport } from "@agent-hub/contract/provider";
import { Membership, type Root } from "@agent-hub/core/internal/domain/membership";
import { applyV1Report } from "@agent-hub/core/internal/providers/runtime/test-support";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import { beforeEach, describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import type { HookMeta } from "./hook-ingress/meta.ts";
import type { Change } from "./sessions.ts";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-10T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const PID = 4242;

function setup(initial: Root[]) {
  let roots = initial;
  const roster = claudeRoster({
    roots: () => roots,
    isAlive: () => true,
    hookGraceMs: 1000,
    rosterWindowMs: 48 * HOUR,
    membership: new Membership({ realpath: (path) => path }),
  });
  const clock = { wall: T0, mono: 10_000 };
  roster.load([], clock.wall);
  const at = () => ({ wall: clock.wall, mono: clock.mono });
  return {
    roster,
    clock,
    setRoots(next: Root[]) {
      roots = next;
    },
    hook(cwd: string, sessionId = S1, event: "SessionStart" | "Stop" = "SessionStart"): Change[] {
      return roster.apply({
        kind: "hook",
        event,
        meta: { hook_event_name: event, session_id: sessionId, cwd } as HookMeta,
        fields: [],
        pid: PID,
        at: at(),
      });
    },
    poll(cwd: string, sessionId = S1): Change[] {
      return roster.apply({
        kind: "poll",
        rows: [
          {
            cwd,
            kind: "interactive",
            startedAt: T0 - 1000,
            pid: PID,
            sessionId,
            status: "idle",
          } as AgentRow,
        ],
        startedAt: at(),
        endedAt: at(),
      });
    },
  };
}

const ROOT_A: Root = { projectId: "prj_A", rootPath: "/w/a", ignoredFolders: ["sandbox", "a/b"] };

describe("FB-50 ignored folders at admission", () => {
  it("a hook from an ignored folder (or inside it) never creates a session or a hookSeen", () => {
    const h = setup([ROOT_A]);
    for (const cwd of ["/w/a/sandbox", "/w/a/sandbox/run-1", "/w/a/a/b/c"]) {
      expect(h.hook(cwd)).toEqual([]);
    }
    expect(h.roster.entry(S1)).toBeUndefined();
    expect(h.roster.rosterSessions(T0)).toEqual([]);
  });

  it("a sibling that only shares the prefix, and the root itself, are admitted", () => {
    const h = setup([ROOT_A]);
    expect(h.hook("/w/a/sandbox2", S1).some((c) => c.kind === "hookSeen")).toBe(true);
    expect(h.hook("/w/a", S2).some((c) => c.kind === "hookSeen")).toBe(true);
  });

  it("a poll row from an ignored folder is dropped; one outside is admitted", () => {
    const h = setup([ROOT_A]);
    h.poll("/w/a/sandbox/x", S1);
    h.poll("/w/a/src", S2);
    expect(h.roster.entry(S1)).toBeUndefined();
    expect(h.roster.entry(S2)).toBeDefined();
  });

  it("a plugin report from an ignored folder leaves no trace", () => {
    const h = setup([ROOT_A]);
    const report = (cwd: string) =>
      ProviderReport.parse({ type: "session", sessionId: "x1", cwd, state: "idle", pid: PID });
    expect(
      applyV1Report(h.roster.store, "demo", report("/w/a/sandbox/p"), { wall: T0, mono: 1 }),
    ).toEqual([]);
    expect(h.roster.store.entry("demo:x1")).toBeUndefined();
    applyV1Report(h.roster.store, "demo", report("/w/a/src"), { wall: T0, mono: 2 });
    expect(h.roster.store.entry("demo:x1")).toBeDefined();
  });

  it("a known session that lies in an ignored folder drops its hooks and leaves the roster", () => {
    const h = setup([{ ...ROOT_A, ignoredFolders: [] }]);
    h.hook("/w/a/sandbox");
    expect(h.roster.rosterSessions(T0)).toHaveLength(1);
    h.setRoots([ROOT_A]);
    h.roster.settingsChanged("prj_A", [], T0);
    expect(h.roster.rosterSessions(T0)).toEqual([]);
    expect(h.hook("/w/a/sandbox", S1, "Stop")).toEqual([]);
    expect(h.roster.wireIfInRoster(S1, T0)).toBeNull();
  });
});

describe("FB-50 changing the list", () => {
  it("removes the sessions that became ignored and adds them back when unignored", () => {
    const h = setup([{ ...ROOT_A, ignoredFolders: [] }]);
    h.hook("/w/a/sandbox");
    h.hook("/w/a/src", S2);
    h.setRoots([ROOT_A]);
    const hidden = h.roster.settingsChanged("prj_A", [], T0);
    expect(hidden).toEqual([
      { kind: "removed", sessionId: S1, projectId: "prj_A", reason: "aged_out" },
    ]);
    h.setRoots([{ ...ROOT_A, ignoredFolders: [] }]);
    const shown = h.roster.settingsChanged("prj_A", ["sandbox", "a/b"], T0);
    expect(shown).toMatchObject([{ kind: "session", event: "added", session: { sessionId: S1 } }]);
    expect(
      h.roster
        .rosterSessions(T0)
        .map((s) => s.sessionId)
        .sort(),
    ).toEqual([S1, S2].sort());
  });

  it("never hides a session the hub launched or hosts", () => {
    const h = setup([ROOT_A]);
    const record = h.roster.entry(S1);
    expect(record).toBeUndefined();
    const hub = {
      projectId: "prj_A",
      origin: "hub",
      holder: "host",
      relativeCwd: "sandbox",
    } as SessionRecord;
    expect(h.roster.isIgnored(hub)).toBe(false);
    expect(h.roster.isIgnored({ ...hub, origin: "cli", holder: "none" })).toBe(true);
  });
});

function asleep(overrides: Partial<SessionRecord>): SessionRecord {
  return {
    sessionId: S1,
    provider: "claude",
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
    pid: null,
    backgroundId: null,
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

describe("FB-50 asleep auto-sweep", () => {
  let h: ReturnType<typeof setup>;
  const none = () => 0;
  beforeEach(() => {
    h = setup([{ projectId: "prj_A", rootPath: "/w/a", sleepSweepMs: 2 * HOUR }]);
  });
  const load = (...records: SessionRecord[]) => h.roster.load(records, T0);

  it("removes a session asleep for at least the limit, not before", () => {
    load(asleep({}));
    expect(h.roster.sweepAsleep(T0 + 2 * HOUR - 1, none)).toEqual([]);
    const flagged = h.roster.sweepAsleep(T0 + 2 * HOUR, none);
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toMatchObject({
      visible: true,
      record: { sessionId: S1, removedAt: T0 + 2 * HOUR },
    });
    expect(h.roster.rosterSessions(T0 + 2 * HOUR)).toEqual([]);
    expect(h.roster.sweepAsleep(T0 + 3 * HOUR, none)).toEqual([]);
  });

  it("measures from the moment the session fell asleep, not from the last activity", () => {
    load(asleep({ lastActivityAt: T0 - 10 * HOUR, stateSince: T0 }));
    expect(h.roster.sweepAsleep(T0 + HOUR, none)).toEqual([]);
    expect(h.roster.sweepAsleep(T0 + 2 * HOUR, none)).toHaveLength(1);
  });

  it("never sweeps with a null limit", () => {
    h.setRoots([{ projectId: "prj_A", rootPath: "/w/a", sleepSweepMs: null }]);
    load(asleep({}));
    expect(h.roster.sweepAsleep(T0 + 1000 * HOUR, none)).toEqual([]);
  });

  it("never sweeps a session with an unseen turn end", () => {
    load(asleep({ lastTurnEndAt: T0 - 1000, seenTurnEndAt: null }));
    expect(h.roster.sweepAsleep(T0 + 10 * HOUR, none)).toEqual([]);
    h.roster.markSeen(S1, null);
    expect(h.roster.sweepAsleep(T0 + 10 * HOUR, none)).toHaveLength(1);
  });

  it("never sweeps a session with an open attention request", () => {
    load(asleep({}));
    expect(h.roster.sweepAsleep(T0 + 10 * HOUR, (id) => (id === S1 ? 1 : 0))).toEqual([]);
    expect(h.roster.sweepAsleep(T0 + 10 * HOUR, none)).toHaveLength(1);
  });

  it("leaves live, idle, working, ended and already removed sessions alone", () => {
    load(
      asleep({ sessionId: "a", live: true, state: "idle" }),
      asleep({ sessionId: "b", state: "working" }),
      asleep({ sessionId: "c", state: "ended" }),
      asleep({ sessionId: "d", removedAt: T0 }),
    );
    expect(h.roster.sweepAsleep(T0 + 10 * HOUR, none)).toEqual([]);
  });

  it("uses each project's own limit; a project without one is never swept", () => {
    h.setRoots([
      { projectId: "prj_A", rootPath: "/w/a", sleepSweepMs: HOUR },
      { projectId: "prj_B", rootPath: "/w/b", sleepSweepMs: 5 * HOUR },
      { projectId: "prj_C", rootPath: "/w/c" },
    ]);
    load(
      asleep({ sessionId: "a" }),
      asleep({ sessionId: "b", projectId: "prj_B" }),
      asleep({ sessionId: "c", projectId: "prj_C" }),
    );
    const ids = (at: number) =>
      h.roster
        .sweepAsleep(at, none)
        .map((e) => e.record.sessionId)
        .sort();
    expect(ids(T0 + 2 * HOUR)).toEqual(["a"]);
    expect(ids(T0 + 6 * HOUR)).toEqual(["b"]);
  });
});
