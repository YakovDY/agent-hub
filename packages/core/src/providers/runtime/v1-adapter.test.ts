/**
 * FB-15 parity through the FB-49 path (`adaptV1Report` + `Roster.upsert`/`ended`), then the
 * `session.upsert` and `session.ended` cases of the roster itself. FB-15: provider plugin reports in the roster reducer (matrix rows 1 to 6 and the restart
 * rule): prefixed ids, membership, watch-only steer, no trace outside a root, idempotence,
 * `ended`, `providerOff`, and Claude signals that never touch a provider's session.
 */
import { Session } from "@agent-hub/contract";
import { type ParsedReport, ProviderReport } from "@agent-hub/contract/provider";
import type { AgentRow } from "@agent-hub/provider-claude/agents-poller/row";
import type { HookMeta } from "@agent-hub/provider-claude/hook-ingress/meta";
import { ClaudeSessions } from "@agent-hub/provider-claude/sessions";
import { beforeEach, describe, expect, it } from "vitest";
import { Membership } from "../../domain/membership.ts";
import { Roster, type RosterEntry, WATCH_ONLY } from "../../domain/roster.ts";
import type { SessionRecord } from "../../store/sessions.ts";
import { applyV1Report } from "./test-support.ts";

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
  const provider = (r: ParsedReport, name = "demo") => applyV1Report(roster, name, r, at());

  beforeEach(() => {
    now = T0;
    alive = new Set();
    roster = new Roster({
      roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
      rosterWindowMs: 48 * 3_600_000,
      membership: new Membership({ realpath: (path) => path }),
    });
    claude = new ClaudeSessions({
      roots: roster.roots,
      membership: roster.membership,
      // Claude's batches are not under test here: they would only reach the core's roster.
      emit: () => undefined,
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
    applyV1Report(fresh, "demo", report(), at());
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

  describe("FB-49 session.upsert and session.ended", () => {
    const upsert = (data: Parameters<Roster["upsert"]>[2], name = "demo", id = "demo:s1") =>
      roster.upsert(name, id, data, at());

    it("admits a first upsert with cwd and state; the record fields land, absent ones stay default", () => {
      const changes = upsert({ cwd: "/w/a/sub", state: "idle" });
      expect(changes[0]).toMatchObject({ kind: "session", event: "added" });
      expect(wire()).toMatchObject({
        sessionId: ID,
        provider: "demo",
        projectId: "prj_A",
        relativeCwd: "sub",
        state: "idle",
        live: true,
        pid: null,
        title: null,
        origin: "unknown",
        holder: "none",
      });
      expect(wire().steer.reason).toBe("watch_only");
    });

    it("ignores a first upsert without cwd or state, and one outside every root", () => {
      expect(upsert({ state: "idle" })).toEqual([]);
      expect(upsert({ cwd: "/w/a/sub" })).toEqual([]);
      expect(upsert({ cwd: "/elsewhere", state: "idle" })).toEqual([]);
      expect(roster.wireSession(ID)).toBeNull();
      expect(roster.size).toBe(0);
    });

    it("a partial update changes only what it names; null clears", () => {
      upsert({
        cwd: "/w/a/sub",
        state: "working",
        title: "T",
        pid: 7,
        activity: { kind: "writing", tool: "Edit" },
      });
      expect(wire()).toMatchObject({ state: "working", title: "T", pid: 7 });
      expect(wire().activity).toMatchObject({ kind: "writing", tool: "Edit" });
      upsert({ title: "Other" });
      expect(wire()).toMatchObject({ state: "working", title: "Other", pid: 7 });
      expect(wire().activity.kind).toBe("writing");
      upsert({ pid: null, title: null });
      expect(wire()).toMatchObject({ pid: null, title: null, state: "working" });
      // Clearing the activity while working falls back to thinking (AD-110).
      upsert({ activity: null });
      expect(wire().activity).toMatchObject({ kind: "thinking", tool: null });
    });

    it("a state change without an activity re-derives it from the state; waiting keeps its reason", () => {
      upsert({ cwd: "/w/a/sub", state: "working" });
      expect(wire().activity.kind).toBe("thinking");
      upsert({ state: "waiting", waitingFor: "permission_prompt" });
      expect(wire()).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
      expect(wire().activity.kind).toBe("calling_user");
      upsert({ state: "idle" });
      expect(wire()).toMatchObject({ state: "idle", waitingFor: null });
      expect(wire().activity.kind).toBe("idle");
    });

    it("an identical upsert changes nothing, and another provider's id is never touched", () => {
      upsert({ cwd: "/w/a/sub", state: "idle" });
      expect(upsert({ state: "idle" })).toEqual([]);
      expect(upsert({ cwd: "/w/a/sub", state: "working" }, "other", ID)).toEqual([]);
      expect(wire().state).toBe("idle");
    });

    it("sets origin, holder, live, endReason and startedAt, and an asleep state ends liveness", () => {
      upsert({
        cwd: "/w/a/sub",
        state: "idle",
        origin: "plugin",
        holder: "plugin",
        startedAt: T0 - 5000,
      });
      expect(wire()).toMatchObject({
        origin: "plugin",
        holder: "plugin",
        startedAt: new Date(T0 - 5000).toISOString(),
      });
      upsert({ state: "asleep", endReason: "other" });
      expect(wire()).toMatchObject({ live: false, state: "asleep", endReason: "other" });
      upsert({ state: "working", live: true, endReason: null });
      expect(wire()).toMatchObject({ live: true, state: "working", endReason: null });
    });

    it("an upsert with a live state brings a session back live after providerOff", () => {
      upsert({ cwd: "/w/a/sub", state: "working" });
      roster.providerOff("demo", at());
      expect(wire()).toMatchObject({ live: false, state: "asleep" });
      upsert({ state: "working" });
      expect(wire()).toMatchObject({ live: true, state: "working" });
      roster.ended("demo", ID, { state: "asleep" }, at());
      expect(wire()).toMatchObject({ live: false, state: "asleep" });
    });

    it("ended puts a live session asleep or ended, with a reason; unknown and not-live are ignored", () => {
      expect(roster.ended("demo", ID, { state: "asleep" }, at())).toEqual([]);
      upsert({ cwd: "/w/a/sub", state: "idle" });
      roster.ended("demo", ID, { state: "ended", endReason: "clear" }, at());
      expect(wire()).toMatchObject({ live: false, state: "ended", endReason: "clear" });
      expect(roster.ended("demo", ID, { state: "asleep" }, at())).toEqual([]);
      expect(wire().state).toBe("ended");
    });
  });
});
