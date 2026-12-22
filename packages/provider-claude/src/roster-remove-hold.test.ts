/**
 * FB-88: the user's removal holds until the session really works again. A relink of a
 * still-running idle host (after a core restart) and a poll of the same idle process keep it;
 * a hub launch or continue, a working or waiting session, or R1 clear it. FB-88 follow-up: a new
 * process that only starts (a SessionStart, a poll row with another pid) keeps it too.
 */

import { Membership } from "@agent-hub/core/internal/domain/membership";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import type { ReadyFrame } from "@agent-hub/session-host/protocol";
import { beforeEach, describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import type { HookMeta } from "./hook-ingress/meta.ts";
import type { Change } from "./sessions.ts";
import type { HostSignalFrame } from "./signals.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "0b5f6c2e-1111-4111-8111-111111111111";
const HOST_PID = 900;
const CLAUDE_PID = 901;
const ISO = new Date(T0).toISOString();

function setup(overrides: Partial<SessionRecord> = {}, openHost = false) {
  const dead = new Set<number>();
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    isAlive: (pid) => !dead.has(pid),
    hookGraceMs: 1000,
    rosterWindowMs: 48 * 3_600_000,
    membership: new Membership({ realpath: (path) => path }),
  });
  const clock = { wall: T0, mono: 10_000 };
  const at = () => {
    clock.wall += 10;
    clock.mono += 10;
    return { wall: clock.wall, mono: clock.mono };
  };
  // What the db holds after the user removed an idle hub session and the core restarted.
  const stored: SessionRecord = {
    sessionId: S1,
    projectId: "prj_A",
    cwd: "/w/a",
    relativeCwd: "",
    title: null,
    origin: "hub",
    kind: "interactive",
    state: "idle",
    stateSince: T0 - 5000,
    waitingFor: null,
    activityKind: "idle",
    activitySince: T0 - 5000,
    currentTool: null,
    live: false,
    pid: CLAUDE_PID,
    backgroundId: null,
    provider: "claude",
    backgroundState: null,
    holder: "none",
    endReason: null,
    removedAt: T0 - 1000,
    firstSeenAt: T0 - 9000,
    startedAt: T0 - 9000,
    lastActivityAt: T0 - 5000,
    lastHookAt: null,
    alert: null,
    alertAt: null,
    lastTurnEndAt: null,
    seenTurnEndAt: null,
    prompted: true,
    warning: null,
    updatedAt: T0 - 1000,
    ...overrides,
  };
  roster.load(
    [stored],
    T0,
    openHost
      ? [{ sessionId: S1, hostPid: HOST_PID, claudePid: CLAUDE_PID, origin: "continue" }]
      : [],
  );
  return {
    roster,
    dead,
    host: (frame: HostSignalFrame): Change[] =>
      roster.apply({ kind: "host", sessionId: S1, frame, at: at() }),
    poll: (row: Partial<AgentRow>): Change[] => {
      const startedAt = at();
      return roster.apply({
        kind: "poll",
        rows: [
          {
            cwd: "/w/a",
            kind: "interactive",
            startedAt: T0 - 9000,
            pid: CLAUDE_PID,
            sessionId: S1,
            status: "idle",
            ...row,
          } as AgentRow,
        ],
        startedAt,
        endedAt: at(),
      });
    },
    hook: (
      event: "SessionStart" | "UserPromptSubmit" | "Stop",
      pid: number,
      extra: Partial<HookMeta> = {},
    ): Change[] =>
      roster.apply({
        kind: "hook",
        event,
        meta: {
          hook_event_name: event,
          session_id: S1,
          cwd: "/w/a",
          prompt_id: "p1",
          ...extra,
        } as HookMeta,
        fields: [],
        pid,
        at: at(),
      }),
    record: (): SessionRecord => {
      const entry = roster.entry(S1);
      if (!entry) throw new Error("no session");
      return entry.record;
    },
  };
}

function ready(extra: Partial<ReadyFrame> = {}): ReadyFrame {
  return {
    t: "ready",
    v: 1,
    hostVersion: "0.1.0",
    sessionId: S1,
    pid: HOST_PID,
    claudePid: CLAUDE_PID,
    projectRoot: "/w/a",
    cwd: "/w/a",
    origin: "continue",
    startedAt: ISO,
    state: "idle",
    waitingFor: null,
    permissionMode: null,
    model: null,
    pending: [],
    lastTurn: null,
    ...extra,
  };
}

const added = (changes: Change[]) =>
  changes.filter((c) => c.kind === "session" && c.event === "added").length;

describe("FB-88: a removal holds until the session really works again", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
  });

  it("a relink of the same idle host keeps the removal; live is true, no session.added", () => {
    const changes = h.host(ready());
    expect(added(changes)).toBe(0);
    expect(h.record()).toMatchObject({ removedAt: T0 - 1000, live: true, holder: "host" });
    expect(h.roster.rosterSessions(T0 + 100)).toEqual([]);
    // A second relink (wake re-read) changes nothing either.
    expect(added(h.host(ready()))).toBe(0);
    expect(h.record().removedAt).toBe(T0 - 1000);
  });

  it("(a) a launch or continue through the hub clears it", () => {
    h.roster.expectHost(S1, { title: null, projectId: "prj_A" });
    const changes = h.host(ready());
    expect(added(changes)).toBe(1);
    expect(h.record().removedAt).toBeNull();
  });

  it("(b) a working host, a waiting host or pending requests clear it", () => {
    expect(added(h.host(ready({ state: "working" })))).toBe(1);
    expect(h.record().removedAt).toBeNull();
    const w = setup();
    w.host(ready({ state: "waiting", waitingFor: "permission_prompt" }));
    expect(w.record().removedAt).toBeNull();
    const p = setup();
    p.host(
      ready({
        pending: [{ requestId: "r1", toolName: "Bash", toolInput: {}, at: ISO }] as never,
      }),
    );
    expect(p.record().removedAt).toBeNull();
  });

  it("(d) a relinked idle host that starts a turn clears it (R1)", () => {
    h.host(ready());
    expect(h.record().removedAt).not.toBeNull();
    const changes = h.host({
      t: "turn",
      phase: "started",
      at: ISO,
      resultSubtype: null,
      isError: null,
      numTurns: null,
    });
    expect(added(changes)).toBe(1);
    expect(h.record().removedAt).toBeNull();
  });

  it("a poll of the same idle process keeps the removal (hub, terminal or PhpStorm session)", () => {
    const changes = h.poll({ status: "idle" });
    expect(added(changes)).toBe(0);
    expect(h.record()).toMatchObject({ removedAt: T0 - 1000, live: true, pid: CLAUDE_PID });
    expect(h.roster.rosterSessions(T0 + 1000)).toEqual([]);
  });

  it("(b) a poll row that is working or waiting clears it", () => {
    expect(added(h.poll({ status: "busy" }))).toBe(1);
    expect(h.record().removedAt).toBeNull();
    const w = setup();
    w.poll({ status: "waiting", waitingFor: "approval" } as never);
    expect(w.record().removedAt).toBeNull();
  });

  it("(c) dropped: a poll row with a different pid, or a SessionStart, keeps it", () => {
    expect(added(h.poll({ pid: 777 }))).toBe(0);
    expect(h.record().removedAt).toBe(T0 - 1000);
    const s = setup();
    expect(added(s.hook("SessionStart", 778))).toBe(0);
    expect(s.record().removedAt).toBe(T0 - 1000);
    // The same start followed by a prompt (R1) brings it back.
    expect(added(s.hook("UserPromptSubmit", 778))).toBe(1);
    expect(s.record().removedAt).toBeNull();
  });
});

/** What a real restart loads: Claude rows are `live` (a host row keeps `holder: host`). */
const LIVE = { live: true } as const;
const PLUGIN = { ...LIVE, origin: "plugin", lastHookAt: T0 - 6000 } as const;
const waitingRow = { status: "waiting", waitingFor: "input needed" } as const;

describe("FB-88 review fixes: live rows after a restart", () => {
  it("1: a removed idle PhpStorm session whose CLI says `input needed` stays removed (refresh)", () => {
    const h = setup(PLUGIN);
    expect(added(h.poll(waitingRow))).toBe(0);
    expect(h.record()).toMatchObject({ removedAt: T0 - 1000, state: "idle" });
  });

  it("1: the same through revive for a not-live row", () => {
    const h = setup({ origin: "plugin", lastHookAt: T0 - 6000 });
    expect(added(h.poll(waitingRow))).toBe(0);
    expect(h.record()).toMatchObject({ removedAt: T0 - 1000, state: "idle", live: true });
  });

  it("1: without hook history the CLI's `input needed` is real work and clears", () => {
    const h = setup({ ...LIVE, origin: "plugin" });
    expect(added(h.poll(waitingRow))).toBe(1);
  });

  it("2: a second writer merely attaching to a removed hub session keeps the removal", () => {
    const h = setup({ ...LIVE, holder: "host" }, true);
    h.host(ready());
    expect(h.record().removedAt).toBe(T0 - 1000);
    expect(added(h.poll({ pid: 777 }))).toBe(0);
    expect(h.record().removedAt).toBe(T0 - 1000);
    // Its own SessionStart as the attaching process does the same; its prompt clears it.
    const k = setup({ ...LIVE, holder: "host" }, true);
    k.host(ready());
    expect(added(k.hook("SessionStart", 778))).toBe(0);
    expect(k.record().removedAt).toBe(T0 - 1000);
    expect(added(k.hook("UserPromptSubmit", 778))).toBe(1);
    expect(k.record().removedAt).toBeNull();
  });

  it("2: an attached second writer that turns working clears a fresh removal", () => {
    const h = setup({ ...LIVE, holder: "host" }, true);
    h.host(ready());
    h.poll({ pid: 777 });
    h.roster.remove(S1, T0 + 500);
    expect(h.record().removedAt).not.toBeNull();
    h.hook("UserPromptSubmit", 777);
    expect(h.record().removedAt).toBeNull();
  });

  it("3: a live record polled with the same or a different pid keeps the removal", () => {
    const same = setup(LIVE);
    expect(added(same.poll({}))).toBe(0);
    expect(same.record().removedAt).toBe(T0 - 1000);
    const other = setup(LIVE);
    expect(added(other.poll({ pid: 777 }))).toBe(0);
    expect(other.record()).toMatchObject({ removedAt: T0 - 1000, pid: 777 });
  });

  it("3: H2 (a live session under a new pid) keeps the removal", () => {
    const h = setup(LIVE);
    expect(added(h.hook("SessionStart", 779, { source: "startup" } as never))).toBe(0);
    expect(h.record()).toMatchObject({ removedAt: T0 - 1000, pid: 779 });
  });

  it("4: a turn that started after the removal clears it on relink; an older one does not", () => {
    const after = setup({ ...LIVE, holder: "host" }, true);
    after.host(
      ready({
        lastTurn: {
          startedAt: new Date(T0 - 500).toISOString(),
          endedAt: null,
          resultSubtype: null,
        },
      }),
    );
    expect(after.record().removedAt).toBeNull();
    const before = setup({ ...LIVE, holder: "host" }, true);
    before.host(
      ready({
        lastTurn: {
          startedAt: new Date(T0 - 3000).toISOString(),
          endedAt: null,
          resultSubtype: null,
        },
      }),
    );
    expect(before.record().removedAt).toBe(T0 - 1000);
  });

  it("5: missed polls of a process that still lives leave no ghost removal; a dead one does", () => {
    const ghost = {
      ...LIVE,
      origin: "cli",
      prompted: false,
      removedAt: null,
      state: "idle",
    } as const;
    const alive = setup(ghost);
    for (let i = 0; i < 4; i += 1) {
      alive.roster.apply({
        kind: "poll",
        rows: [],
        startedAt: { wall: T0 + 1000 * (i + 1), mono: 50_000 + 1000 * i },
        endedAt: { wall: T0 + 1000 * (i + 1) + 100, mono: 50_100 + 1000 * i },
      });
    }
    expect(alive.record()).toMatchObject({ live: false, removedAt: null });
    const dead = setup(ghost);
    dead.dead.add(CLAUDE_PID);
    for (let i = 0; i < 4; i += 1) {
      dead.roster.apply({
        kind: "poll",
        rows: [],
        startedAt: { wall: T0 + 1000 * (i + 1), mono: 50_000 + 1000 * i },
        endedAt: { wall: T0 + 1000 * (i + 1) + 100, mono: 50_100 + 1000 * i },
      });
    }
    expect(dead.record().removedAt).not.toBeNull();
  });

  it("6: H5 keeps the removal for any pid; hooks that start work clear through R1", () => {
    const same = setup();
    expect(added(same.hook("Stop", CLAUDE_PID))).toBe(0);
    expect(same.record()).toMatchObject({ live: true, removedAt: T0 - 1000 });
    const other = setup();
    expect(added(other.hook("Stop", 779))).toBe(0);
    expect(other.record().removedAt).toBe(T0 - 1000);
    const work = setup();
    expect(added(work.hook("UserPromptSubmit", CLAUDE_PID))).toBe(1);
  });

  it("6: H1 of the same pid keeps a removal for every source", () => {
    for (const source of ["compact", "startup", "clear", "resume"]) {
      const h = setup();
      expect(added(h.hook("SessionStart", CLAUDE_PID, { source } as never))).toBe(0);
      expect(h.record().removedAt).toBe(T0 - 1000);
    }
  });

  it("P3: an expected host clears the removal on a same-pid idle row", () => {
    const h = setup();
    h.roster.expectHost(S1, { title: null, projectId: "prj_A" });
    expect(added(h.poll({}))).toBe(1);
    expect(h.record().removedAt).toBeNull();
  });
});
