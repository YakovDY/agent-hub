/**
 * The roster's registry path (story 1.8, criteria 1, 2, 4): `holder` follows the Swttch
 * registry, `origin` becomes `plugin` at P1, P4, H1/H3 and on the registry signal itself, and
 * `health.swttch` takes the registry's value.
 */
import { Session } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import type { AgentRow } from "../adapters/agents-poller/row.ts";
import type { HookEventName } from "../adapters/hook-ingress/meta.ts";
import { Membership } from "./membership.ts";
import { type Change, Roster } from "./roster.ts";
import type { RegistryEntry, RegistrySignal } from "./signals.ts";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const PID = 4242;
const PID2 = 4343;
const OWNER = 900;

function setup() {
  const roots = [{ projectId: "prj_A", rootPath: "/w/a" }];
  const dead = new Set<number>();
  const roster = new Roster({
    roots: () => roots,
    isAlive: (pid) => !dead.has(pid),
    hookGraceMs: 1000,
    rosterWindowMs: 48 * HOUR,
    membership: new Membership({ realpath: (path) => path }),
  });
  const clock = { wall: T0, mono: 10_000 };
  const advance = (ms: number) => {
    clock.wall += ms;
    clock.mono += ms;
  };
  const row = (overrides: Partial<AgentRow> = {}): AgentRow => ({
    pid: PID,
    cwd: "/w/a/sub",
    kind: "interactive",
    startedAt: T0 - 1000,
    sessionId: S1,
    status: "idle",
    ...overrides,
  });
  return {
    roster,
    dead,
    row,
    poll(rows: AgentRow[]): Change[] {
      const signal = {
        kind: "poll" as const,
        rows,
        startedAt: { wall: clock.wall, mono: clock.mono },
        endedAt: { wall: clock.wall + 100, mono: clock.mono + 100 },
      };
      advance(200);
      return roster.apply(signal);
    },
    registry(entries: RegistryEntry[], swttch: RegistrySignal["swttch"] = "ok"): Change[] {
      const changes = roster.apply({
        kind: "registry",
        entries,
        swttch,
        at: { wall: clock.wall, mono: clock.mono },
      });
      advance(100);
      return changes;
    },
    hook(event: HookEventName, pid: number | null, sessionId = S1): Change[] {
      const changes = roster.apply({
        kind: "hook",
        event,
        meta: { session_id: sessionId, cwd: "/w/a", hook_event_name: event },
        fields: ["session_id", "cwd", "hook_event_name"],
        pid,
        at: { wall: clock.wall, mono: clock.mono },
      });
      advance(100);
      return changes;
    },
    record(sessionId = S1) {
      const entry = roster.entry(sessionId);
      if (!entry) throw new Error(`no session ${sessionId}`);
      return entry.record;
    },
  };
}

const entryOf = (pid: number, sessionId: string): RegistryEntry => ({
  pid,
  sessionId,
  ownerPid: OWNER,
});

function sessionChanges(changes: Change[]) {
  return changes.filter((change) => change.kind === "session");
}

describe("roster: registry holder and origin", () => {
  it("P1: a row whose PID has a registry entry is created with origin and holder plugin", () => {
    const h = setup();
    h.registry([entryOf(PID, S1)]);
    const changes = sessionChanges(h.poll([h.row()]));
    expect(changes).toHaveLength(1);
    const session = Session.parse(changes[0]?.session);
    expect(session).toMatchObject({ origin: "plugin", holder: "plugin", live: true });
  });

  it("a late entry turns a cli session into plugin/plugin with one session.updated", () => {
    const h = setup();
    h.poll([h.row()]);
    expect(h.record()).toMatchObject({ origin: "cli", holder: "none" });
    const changes = sessionChanges(h.registry([entryOf(PID, S1)]));
    expect(changes.map((c) => [c.event, c.session.origin, c.session.holder])).toEqual([
      ["updated", "plugin", "plugin"],
    ]);
    // The same state again changes nothing.
    expect(h.registry([entryOf(PID, S1)])).toEqual([]);
  });

  it("P4: a cli session becomes plugin on the next row once an entry exists", () => {
    const h = setup();
    h.poll([h.row()]);
    // The roster saw the entry but the session is checked again at P4 too.
    h.registry([entryOf(PID, S1)]);
    h.poll([h.row()]);
    expect(h.record()).toMatchObject({ origin: "plugin", holder: "plugin" });
  });

  it("H1/H3: a hook-first session with an entry for its PID is plugin/plugin", () => {
    const h = setup();
    h.registry([entryOf(PID, S1)]);
    h.hook("SessionStart", PID);
    expect(h.record()).toMatchObject({ origin: "plugin", holder: "plugin" });

    const h3 = setup();
    h3.registry([entryOf(PID, S1)]);
    h3.hook("UserPromptSubmit", PID);
    expect(h3.record()).toMatchObject({ origin: "plugin", holder: "plugin", state: "working" });
  });

  it("an unknown-origin session (hook first) is upgraded when the entry arrives later", () => {
    const h = setup();
    h.hook("SessionStart", PID);
    expect(h.record()).toMatchObject({ origin: "unknown", holder: "none" });
    h.registry([entryOf(PID, S1)]);
    expect(h.record()).toMatchObject({ origin: "plugin", holder: "plugin" });
  });

  it("a session with no PID yet matches by sessionId", () => {
    const h = setup();
    h.hook("SessionStart", null);
    expect(h.record().pid).toBeNull();
    h.registry([entryOf(PID, S1)]);
    expect(h.record()).toMatchObject({ origin: "plugin", holder: "plugin" });
  });

  it("entry gone: holder none, origin stays plugin", () => {
    const h = setup();
    h.registry([entryOf(PID, S1)]);
    h.poll([h.row()]);
    const changes = sessionChanges(h.registry([]));
    expect(changes.map((c) => [c.event, c.session.origin, c.session.holder])).toEqual([
      ["updated", "plugin", "none"],
    ]);
  });

  it("a session that is not live is never held; X1 gone sets holder none", () => {
    const h = setup();
    h.registry([entryOf(PID, S1)]);
    h.poll([h.row()]);
    expect(h.record().holder).toBe("plugin");
    h.poll([]);
    h.poll([]);
    expect(h.record()).toMatchObject({ live: false, state: "asleep", holder: "none" });
    // The entry is still listed (e.g. a stale file): a not-live session stays unheld.
    expect(h.registry([entryOf(PID, S1)])).toEqual([]);
    expect(h.record().holder).toBe("none");
  });

  it("background and hub sessions are left alone", () => {
    const h = setup();
    h.poll([h.row({ kind: "background", id: "bg1" })]);
    expect(h.record()).toMatchObject({ origin: "background", holder: "none" });
    expect(sessionChanges(h.registry([entryOf(PID, S1)]))).toEqual([]);
    expect(h.record()).toMatchObject({ origin: "background", holder: "none" });

    const hub = setup();
    hub.poll([hub.row({ pid: PID2, sessionId: S2 })]);
    hub.record(S2).origin = "hub";
    expect(sessionChanges(hub.registry([entryOf(PID2, S2)]))).toEqual([]);
    expect(hub.record(S2)).toMatchObject({ origin: "hub", holder: "none" });
  });

  it("an entry whose PID differs from the session's does not hold it", () => {
    const h = setup();
    h.poll([h.row()]);
    expect(sessionChanges(h.registry([entryOf(PID2, S1)]))).toEqual([]);
    expect(h.record()).toMatchObject({ origin: "cli", holder: "none" });
  });

  it("sessions outside every root are never created by a registry signal", () => {
    const h = setup();
    expect(
      sessionChanges(h.registry([entryOf(PID, "99999999-9999-4999-8999-999999999999")])),
    ).toEqual([]);
    expect(h.roster.size).toBe(0);
  });

  it("health.swttch: one health change per transition, none when unchanged", () => {
    const h = setup();
    expect(h.roster.health.swttch).toBe("absent");
    expect(h.registry([], "absent")).toEqual([]);
    const toOk = h.registry([], "ok");
    expect(toOk).toEqual([{ kind: "health", health: expect.objectContaining({ swttch: "ok" }) }]);
    expect(h.registry([], "ok")).toEqual([]);
    for (const value of ["failing", "disabled", "absent"] as const) {
      const changes = h.registry([], value);
      expect(changes.filter((c) => c.kind === "health")).toHaveLength(1);
      expect(h.roster.health.swttch).toBe(value);
    }
  });

  it("registry health never touches agentsPoll and polls never touch swttch", () => {
    const h = setup();
    h.registry([], "failing");
    h.poll([h.row()]);
    expect(h.roster.health).toMatchObject({ agentsPoll: "ok", swttch: "failing" });
  });
});
