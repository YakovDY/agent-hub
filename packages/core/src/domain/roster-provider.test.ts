/**
 * FB-15: provider plugin reports in the roster reducer (matrix rows 1 to 6 and the restart
 * rule): prefixed ids, membership, watch-only steer, no trace outside a root, idempotence,
 * `ended`, `providerOff`, and Claude signals that never touch a provider's session.
 */
import { Session } from "@agent-hub/contract";
import { type ParsedReport, ProviderReport } from "@agent-hub/contract/provider";
import { beforeEach, describe, expect, it } from "vitest";
import type { AgentRow } from "../providers/claude/agents-poller/row.ts";
import type { HookMeta } from "../providers/claude/hook-ingress/meta.ts";
import { ClaudeSessions } from "../providers/claude/sessions.ts";
import type { SessionRecord } from "../store/sessions.ts";
import { Membership } from "./membership.ts";
import { Roster, type RosterEntry, WATCH_ONLY } from "./roster.ts";

const T0 = Date.parse("2026-12-04T10:00:00.000Z");
const ID = "demo:s1";

function report(extra: Record<string, unknown> = {}): ParsedReport {
  return ProviderReport.parse({
    type: "session",
    sessionId: "s1",
    cwd: "/w/a/sub",
    state: "idle",
    pid: 4242,
    ...extra,
  });
}

describe("provider reports in the roster", () => {
  let roster: Roster;
  let claude: ClaudeSessions;
  let now: number;
  let alive: Set<number>;
  const at = () => {
    now += 10;
    return { wall: now, mono: now };
  };
  const provider = (r: ParsedReport, name = "demo") => roster.report(name, r, at());

  beforeEach(() => {
    now = T0;
    alive = new Set();
    roster = new Roster({
      roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
      rosterWindowMs: 48 * 3_600_000,
      membership: new Membership({ realpath: (path) => path }),
    });
    claude = new ClaudeSessions({
      roster,
      isAlive: (pid) => alive.has(pid),
      hookGraceMs: 1000,
    });
  });

  const wire = () => {
    const session = roster.wireSession(ID);
    if (!session) throw new Error("no session");
    return Session.parse(session);
  };

  it("admits a session under a root with a prefixed id, watch-only steer and session.added", () => {
    const changes = provider(report({ title: "  Work  ", state: "working", tool: "Edit" }));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: "session", event: "added" });
    const s = wire();
    expect(s).toMatchObject({
      sessionId: ID,
      provider: "demo",
      projectId: "prj_A",
      relativeCwd: "sub",
      title: "Work",
      origin: "unknown",
      holder: "none",
      state: "working",
      live: true,
      pid: 4242,
    });
    expect(s.activity).toMatchObject({ kind: "writing", tool: "Edit" });
    expect(s.steer).toEqual({
      message: false,
      interrupt: false,
      continue: false,
      stop: false,
      reason: "watch_only",
    });
  });

  it("an identical report changes nothing", () => {
    provider(report());
    expect(provider(report())).toEqual([]);
  });

  it("follows state, waiting reason and an explicit activity", () => {
    provider(report());
    const changes = provider(report({ state: "waiting", waitingFor: "permission_prompt" }));
    expect(changes[0]).toMatchObject({ event: "updated" });
    expect(wire()).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
    provider(report({ state: "working", activity: "running" }));
    expect(wire()).toMatchObject({ state: "working", waitingFor: null });
    expect(wire().activity.kind).toBe("running");
  });

  it("drops a session outside every root without a trace", () => {
    expect(provider(report({ cwd: "/elsewhere/secret" }))).toEqual([]);
    expect(roster.wireSession(ID)).toBeNull();
    expect(roster.size).toBe(0);
  });

  it("ended and unknown ended reports", () => {
    expect(provider({ type: "ended", sessionId: "nope", state: "asleep" })).toEqual([]);
    provider(report());
    provider({ type: "ended", sessionId: "s1", state: "ended" });
    expect(wire()).toMatchObject({ live: false, state: "ended" });
    expect(provider({ type: "ended", sessionId: "s1", state: "asleep" })).toEqual([]);
    expect(wire().state).toBe("ended");
    provider(report({ state: "working" }));
    expect(wire()).toMatchObject({ live: true, state: "working" });
  });

  it("providerOff puts every live session of that provider asleep", () => {
    provider(report());
    provider(report({ sessionId: "s2" }), "other");
    const changes = roster.providerOff("demo", at());
    expect(changes).toHaveLength(1);
    expect(wire()).toMatchObject({ live: false, state: "asleep" });
    expect(roster.wireSession("other:s2")?.live).toBe(true);
  });

  it("is not touched by Claude polls, probes or registry signals", () => {
    provider(report());
    const stamp = at();
    for (let i = 0; i < 3; i += 1) {
      claude.apply({
        kind: "poll",
        rows: [],
        startedAt: at(),
        endedAt: at(),
        previousStartedAt: null,
      });
    }
    claude.apply({
      kind: "pollFailed",
      startedAt: stamp,
      endedAt: stamp,
      previousStartedAt: null,
      reason: "exit",
    });
    claude.apply({ kind: "probe", alive: new Map([[4242, false]]), at: at() });
    claude.apply({
      kind: "registry",
      entries: [{ pid: 4242, sessionId: "x", ownerPid: 1 }],
      swttch: "ok",
      at: at(),
    });
    expect(wire()).toMatchObject({ live: true, state: "idle", holder: "none", origin: "unknown" });
    expect(claude.livePids()).toEqual([]);
    expect(claude.anyBusy()).toBe(false);
  });

  it("ignores hooks, host frames and poll rows with a colon in the session id", () => {
    expect(
      claude.apply({
        kind: "hook",
        event: "SessionStart",
        meta: { session_id: ID, cwd: "/w/a/sub" } as HookMeta,
        fields: [],
        pid: process.pid,
        at: at(),
      }),
    ).toEqual([]);
    expect(
      claude.apply({
        kind: "host",
        sessionId: ID,
        frame: { t: "link_lost", hostAlive: false },
        at: at(),
      }),
    ).toEqual([]);
    alive.add(process.pid);
    claude.apply({
      kind: "poll",
      rows: [
        {
          sessionId: ID,
          cwd: "/w/a/sub",
          kind: "interactive",
          startedAt: T0,
          pid: process.pid,
          status: "busy",
        } as AgentRow,
      ],
      startedAt: at(),
      endedAt: at(),
      previousStartedAt: null,
    });
    expect(roster.size).toBe(0);
  });

  it("after a restart a stored live provider session is asleep until it reports again", () => {
    provider(report());
    const stored: SessionRecord = { ...roster.entry(ID)?.record } as SessionRecord;
    // `main` runs `sleepProviderSessions` before `load`; the loaded record is the asleep one.
    const asleep: SessionRecord = {
      ...stored,
      live: false,
      state: "asleep",
      activityKind: "sleeping",
    };
    const fresh = new Roster({
      roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
      rosterWindowMs: 48 * 3_600_000,
      membership: new Membership({ realpath: (path) => path }),
    });
    fresh.load([{ record: asleep }], now);
    expect(fresh.wireSession(ID)).toMatchObject({ live: false, state: "asleep", provider: "demo" });
    fresh.report("demo", report(), at());
    expect(fresh.wireSession(ID)).toMatchObject({ live: true, state: "idle" });
  });

  it("Claude's sessions cannot see or change a plugin's session", () => {
    provider(report());
    expect(claude.entry(ID)).toBeUndefined();
    const own = roster.provider<RosterEntry>("claude", {
      wire: () => ({ steer: WATCH_ONLY }),
      warning: () => null,
    });
    expect(own.get(ID)).toBeUndefined();
    expect([...own.all()]).toEqual([]);
    const demo = roster.provider<RosterEntry>("demo", {
      wire: () => ({ steer: WATCH_ONLY }),
      warning: () => null,
    });
    expect(demo.get(ID)?.record.sessionId).toBe(ID);
    expect([...demo.all()]).toHaveLength(1);
    const record = demo.get(ID)?.record;
    if (!record) throw new Error("no record");
    expect(() => own.add({ record })).toThrow();
  });
});
