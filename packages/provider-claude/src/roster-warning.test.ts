/**
 * E02 story 4 reducer coverage (AD-42, AD-43 row HL6): `warning` `continued_in_hub` for a
 * plugin-origin session a continue host holds, `second_writer` while another live process runs
 * a host-held session (set by its `SessionStart` hook or a poll row, cleared by a poll without
 * it, a dead probe tick or its `SessionEnd`), precedence, clearing at every liveness end, the
 * `load` rule, and `steer.continue` following the registry.
 */
import { Session } from "@agent-hub/contract";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import type { ReadyFrame } from "@agent-hub/session-host/protocol";
import { beforeEach, describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import type { HookEventName, HookMeta } from "./hook-ingress/meta.ts";
import type { Change } from "./sessions.ts";
import type { HostSignalFrame, Signal } from "./signals.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "0b5f6c2e-1111-4111-8111-111111111111";
const HOST_PID = 900;
const CLAUDE_PID = 901;
const OLD_PID = 555;
const FOREIGN_PID = 777;
const ISO = new Date(T0).toISOString();

/** A stored, asleep session (as `load` gets it from the store). */
function stored(extra: Partial<SessionRecord> = {}): SessionRecord {
  return {
    sessionId: S1,
    projectId: "prj_A",
    cwd: "/w/a/sub",
    relativeCwd: "sub",
    title: "Old work",
    origin: "plugin",
    kind: "interactive",
    state: "asleep",
    stateSince: T0 - 60_000,
    waitingFor: null,
    activityKind: "sleeping",
    activitySince: T0 - 60_000,
    currentTool: null,
    live: false,
    pid: OLD_PID,
    backgroundId: null,
    provider: "claude",
    backgroundState: null,
    holder: "none",
    endReason: null,
    removedAt: null,
    firstSeenAt: T0 - 600_000,
    startedAt: T0 - 600_000,
    lastActivityAt: T0 - 60_000,
    lastHookAt: null,
    alert: null,
    alertAt: null,
    lastTurnEndAt: null,
    seenTurnEndAt: null,
    prompted: true,
    warning: null,
    updatedAt: T0 - 60_000,
    ...extra,
  };
}

function setup(records: SessionRecord[] = [stored()]) {
  const dead = new Set<number>();
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    isAlive: (pid) => !dead.has(pid),
    hookGraceMs: 1000,
    rosterWindowMs: 48 * 3_600_000,
    membership: new Membership({ realpath: (path) => path }),
  });
  roster.load(records, T0);
  const clock = { wall: T0, mono: 10_000 };
  const at = () => {
    clock.wall += 10;
    clock.mono += 10;
    return { wall: clock.wall, mono: clock.mono };
  };
  return {
    roster,
    dead,
    clock,
    at,
    host(frame: HostSignalFrame): Change[] {
      return roster.apply({ kind: "host", sessionId: S1, frame, at: at() });
    },
    hook(event: HookEventName, pid: number | null, meta: Partial<HookMeta> = {}): Change[] {
      return roster.apply({
        kind: "hook",
        event,
        meta: { session_id: S1, cwd: "/w/a/sub", ...meta } as HookMeta,
        fields: [],
        pid,
        at: at(),
      });
    },
    poll(rows: Array<Partial<AgentRow>>, startedAt = at()): Change[] {
      return roster.apply({
        kind: "poll",
        rows: rows.map(
          (row) =>
            ({
              cwd: "/w/a/sub",
              kind: "interactive",
              startedAt: T0 - 1000,
              pid: CLAUDE_PID,
              sessionId: S1,
              status: "idle",
              ...row,
            }) as AgentRow,
        ),
        startedAt,
        endedAt: at(),
      });
    },
    probe(alive: Array<[number, boolean]>): Change[] {
      return roster.apply({ kind: "probe", alive: new Map(alive), at: at() });
    },
    registry(sessionIds: string[]): Change[] {
      return roster.apply({
        kind: "registry",
        entries: sessionIds.map((sessionId, i) => ({ pid: 4000 + i, sessionId, ownerPid: 5 })),
        swttch: "ok",
        at: at(),
      });
    },
    apply(signal: Signal) {
      return roster.apply(signal);
    },
    record(): SessionRecord {
      const entry = roster.entry(S1);
      if (!entry) throw new Error("no session");
      return entry.record;
    },
    wire(): Session {
      const session = roster.wireSession(S1);
      if (!session) throw new Error("no session");
      return Session.parse(session);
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
    cwd: "/w/a/sub",
    origin: "continue",
    startedAt: ISO,
    state: "starting",
    waitingFor: null,
    permissionMode: null,
    model: null,
    pending: [],
    lastTurn: null,
    ...extra,
  };
}

const exiting: HostSignalFrame = { t: "exiting", reason: "stop_command", code: 0, at: ISO };

function updates(changes: Change[]) {
  return changes.flatMap((c) => (c.kind === "session" && c.event === "updated" ? [c] : []));
}

/** A continue of the stored session: the launcher's expectation, then HL1. */
function continued(h: ReturnType<typeof setup>, extra: Partial<ReadyFrame> = {}): Change[] {
  h.roster.expectHost(S1, { title: null, projectId: "prj_A" });
  return h.host(ready(extra));
}

describe("roster: continued_in_hub (AD-42)", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
  });

  it("a continued plugin-origin session: same id and origin, holder host, the warning; HL4 clears it", () => {
    const changes = continued(h);
    expect(h.wire()).toMatchObject({
      sessionId: S1,
      origin: "plugin",
      holder: "host",
      live: true,
      title: "Old work",
      cwd: "/w/a/sub",
      warning: "continued_in_hub",
    });
    expect(changes.find((c) => c.kind === "session")).toMatchObject({
      record: { warning: "continued_in_hub" },
    });
    const ended = updates(h.host(exiting));
    expect(ended).toHaveLength(1);
    expect(ended[0]?.session).toMatchObject({ warning: null, holder: "none", live: false });
    expect(h.record().warning).toBeNull();
  });

  it("is null for a continued hub or cli session and for a launch host", () => {
    const hub = setup([stored({ origin: "hub" })]);
    continued(hub);
    expect(hub.wire()).toMatchObject({ origin: "hub", holder: "host", warning: null });
    const cli = setup([stored({ origin: "cli" })]);
    continued(cli);
    // HL1 upgrades origin only for `ready.origin = launch`.
    expect(cli.wire()).toMatchObject({ origin: "cli", warning: null });
    const launch = setup();
    continued(launch, { origin: "launch" });
    expect(launch.wire()).toMatchObject({ origin: "plugin", warning: null });
  });

  it("clears when liveness ends without HL4 (two missed polls, X1)", () => {
    continued(h);
    h.host({ t: "link_lost", hostAlive: true });
    h.poll([]);
    h.poll([]);
    expect(h.wire()).toMatchObject({ live: false, holder: "none", warning: null });
  });

  it("a continued session without the CLI PID drops the stale PID and adopts the host's first hook", () => {
    continued(h, { claudePid: null });
    expect(h.record().pid).toBeNull();
    h.hook("SessionStart", 950, { source: "resume" } as Partial<HookMeta>);
    expect(h.record()).toMatchObject({ pid: 950, live: true });
    expect(h.wire().warning).toBe("continued_in_hub");
  });
});

describe("roster: HL6 second writer", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup([stored({ origin: "hub" })]);
    continued(h);
    h.host({
      t: "turn",
      phase: "started",
      at: ISO,
      resultSubtype: null,
      isError: null,
      numTurns: null,
    });
    h.host({
      t: "turn",
      phase: "ended",
      at: ISO,
      resultSubtype: "success",
      isError: false,
      numTurns: 1,
    });
  });

  it("a SessionStart of another live PID sets second_writer; pid, live, state and holder follow the host", () => {
    const before = { ...h.record() };
    const changes = updates(
      h.hook("SessionStart", FOREIGN_PID, { source: "resume" } as Partial<HookMeta>),
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]?.session).toMatchObject({ warning: "second_writer" });
    expect(h.record()).toMatchObject({
      pid: CLAUDE_PID,
      live: true,
      state: before.state,
      holder: "host",
    });
    // Its other hooks show on the wire only (FB-8); the record follows the host.
    h.hook("UserPromptSubmit", FOREIGN_PID);
    h.hook("PreToolUse", FOREIGN_PID, { tool_name: "Bash", tool_use_id: "t1" });
    expect(h.record()).toMatchObject({ pid: CLAUDE_PID, state: "idle", live: true });
    expect(h.wire().state).toBe("working");
    expect(h.wire().activity.tool).toBe("Bash");
    h.hook("Stop", FOREIGN_PID);
    expect(h.record()).toMatchObject({ pid: CLAUDE_PID, state: "idle", live: true });
    expect(h.wire().state).toBe("idle");
    // Its SessionEnd ends it; the session stays live and held.
    const cleared = updates(h.hook("SessionEnd", FOREIGN_PID, { reason: "other" }));
    expect(cleared[0]?.session).toMatchObject({ warning: null, live: true, holder: "host" });
    expect(h.record()).toMatchObject({ state: "idle", endReason: null });
  });

  it("the host's own hooks still apply, and a dead foreign PID is ignored", () => {
    h.hook("UserPromptSubmit", CLAUDE_PID);
    expect(h.record().state).toBe("working");
    h.dead.add(FOREIGN_PID);
    h.hook("SessionStart", FOREIGN_PID);
    expect(h.wire().warning).toBeNull();
    // Hooks without a PID header apply as before.
    h.hook("Stop", null);
    expect(h.record().state).toBe("idle");
  });

  it("a poll row of another live PID sets it; P9 and followRow never adopt that PID", () => {
    const changes = updates(
      h.poll([
        { pid: CLAUDE_PID, status: "idle" },
        { pid: FOREIGN_PID, status: "busy", startedAt: T0 + 5_000, name: "random" },
      ]),
    );
    expect(changes[0]?.session).toMatchObject({ warning: "second_writer" });
    expect(h.record()).toMatchObject({ pid: CLAUDE_PID, state: "idle", live: true });
    // Only the foreign row listed: still no X1 miss, still no adoption.
    h.poll([{ pid: FOREIGN_PID, status: "busy" }]);
    h.poll([{ pid: FOREIGN_PID, status: "busy" }]);
    expect(h.record()).toMatchObject({ pid: CLAUDE_PID, live: true, state: "idle" });
    expect(h.wire().warning).toBe("second_writer");
    // A successful poll without it clears the warning.
    const cleared = updates(h.poll([{ pid: CLAUDE_PID }]));
    expect(cleared[0]?.session).toMatchObject({ warning: null, live: true, holder: "host" });
  });

  it("a poll that started before the hook set it does not clear it", () => {
    const early = h.at();
    h.hook("SessionStart", FOREIGN_PID);
    h.poll([{ pid: CLAUDE_PID }], early);
    expect(h.wire().warning).toBe("second_writer");
    h.poll([{ pid: CLAUDE_PID }]);
    expect(h.wire().warning).toBeNull();
  });

  it("the probe watches the second writer and clears it when that PID is dead", () => {
    h.hook("SessionStart", FOREIGN_PID);
    expect(h.roster.livePids()).toEqual(expect.arrayContaining([CLAUDE_PID, FOREIGN_PID]));
    expect(h.probe([[FOREIGN_PID, true]])).toEqual([]);
    const cleared = updates(h.probe([[FOREIGN_PID, false]]));
    expect(cleared[0]?.session).toMatchObject({ warning: null, live: true });
    expect(h.roster.livePids()).not.toContain(FOREIGN_PID);
  });

  it("HL4 clears it", () => {
    h.hook("SessionStart", FOREIGN_PID);
    h.host(exiting);
    expect(h.wire()).toMatchObject({ warning: null, live: false, holder: "none" });
    expect(h.roster.livePids()).not.toContain(FOREIGN_PID);
  });

  it("never applies to a session no host holds (H2 adopts the new PID as before)", () => {
    const plain = setup([stored({ live: true, state: "idle", pid: 100, origin: "cli" })]);
    plain.hook("SessionStart", 200);
    expect(plain.record().pid).toBe(200);
    expect(plain.wire().warning).toBeNull();
  });
});

describe("roster: warning precedence", () => {
  it("second_writer wins over continued_in_hub and gives way to it when the writer is gone", () => {
    const h = setup();
    continued(h);
    expect(h.wire().warning).toBe("continued_in_hub");
    h.hook("SessionStart", FOREIGN_PID);
    expect(h.wire().warning).toBe("second_writer");
    h.hook("SessionEnd", FOREIGN_PID);
    expect(h.wire().warning).toBe("continued_in_hub");
  });
});

describe("roster: load keeps continued_in_hub only for a kept held view", () => {
  const openRow = (origin: "launch" | "continue") => ({
    sessionId: S1,
    hostPid: HOST_PID,
    claudePid: CLAUDE_PID,
    origin,
  });
  const held = (warning: string | null) =>
    stored({ live: true, state: "idle", holder: "host", pid: CLAUDE_PID, warning });

  function loaded(records: SessionRecord[], hosts: Array<ReturnType<typeof openRow>>) {
    const roster = claudeRoster({
      roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
      isAlive: () => true,
      hookGraceMs: 1000,
      rosterWindowMs: 48 * 3_600_000,
    });
    roster.load(records, T0, hosts);
    return roster.wireSession(S1);
  }

  it.each([
    [
      "held continue view keeps continued_in_hub",
      held("continued_in_hub"),
      [openRow("continue")],
      "continued_in_hub",
    ],
    [
      "second_writer is dropped (re-detected)",
      held("second_writer"),
      [openRow("continue")],
      "continued_in_hub",
    ],
    ["second_writer of a launch host is dropped", held("second_writer"), [openRow("launch")], null],
    ["no open hosts row: no held view, no warning", held("continued_in_hub"), [], null],
    ["a not-live session never keeps one", stored({ warning: "continued_in_hub" }), [], null],
  ])("%s", (_name, record, hosts, warning) => {
    expect(loaded([record], hosts)?.warning).toBe(warning);
  });
});

describe("roster: steer.continue follows the registry (AD-42)", () => {
  it("is false while the registry lists a not-live session; the flip is a session.updated", () => {
    const h = setup();
    expect(h.wire().steer).toMatchObject({ continue: true, reason: "not_live" });
    expect(h.roster.registryListed(S1)).toBe(false);
    const listed = updates(h.registry([S1]));
    expect(listed).toHaveLength(1);
    expect(listed[0]?.session.steer).toMatchObject({ continue: false, reason: "not_live" });
    expect(h.roster.registryListed(S1)).toBe(true);
    expect(updates(h.registry([S1]))).toEqual([]);
    const gone = updates(h.registry([]));
    expect(gone[0]?.session.steer).toMatchObject({ continue: true });
  });
});

describe("roster: FB-8 second writer state", () => {
  let h: ReturnType<typeof setup>;
  const turn = (phase: "started" | "ended") =>
    h.host({
      t: "turn",
      phase,
      at: ISO,
      resultSubtype: phase === "ended" ? "success" : null,
      isError: phase === "ended" ? false : null,
      numTurns: phase === "ended" ? 1 : null,
    });
  beforeEach(() => {
    h = setup([stored({ origin: "hub" })]);
    continued(h);
    turn("started");
    turn("ended");
  });

  it("replay: the writer's prompt shows working; the record keeps the host's state", () => {
    h.hook("SessionStart", FOREIGN_PID);
    const changes = updates(h.hook("UserPromptSubmit", FOREIGN_PID));
    expect(changes).toHaveLength(1);
    expect(changes[0]?.session).toMatchObject({ state: "working", warning: "second_writer" });
    expect(h.wire()).toMatchObject({ state: "working", warning: "second_writer" });
    expect(h.record()).toMatchObject({ state: "idle", pid: CLAUDE_PID, holder: "host" });
    expect(h.roster.anyBusy()).toBe(true);
  });

  it("tool, wait and stop follow the writer", () => {
    h.hook("SessionStart", FOREIGN_PID);
    h.hook("UserPromptSubmit", FOREIGN_PID);
    h.hook("PreToolUse", FOREIGN_PID, { tool_name: "Bash", tool_use_id: "t1" });
    expect(h.wire().activity).toMatchObject({ kind: "running", tool: "Bash" });
    h.hook("PermissionRequest", FOREIGN_PID, { tool_name: "Bash" });
    expect(h.wire()).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
    h.hook("Stop", FOREIGN_PID);
    expect(h.wire()).toMatchObject({ state: "idle", waitingFor: null });
    expect(h.roster.anyBusy()).toBe(false);
  });

  it("a writer's main-agent tool failure sets toolErrorAt; a late one after Stop does not", () => {
    h.hook("SessionStart", FOREIGN_PID);
    h.hook("UserPromptSubmit", FOREIGN_PID, { prompt_id: "w1" });
    h.hook("PreToolUse", FOREIGN_PID, { tool_name: "Bash", tool_use_id: "t1", prompt_id: "w1" });
    expect(h.wire().toolErrorAt).toBeNull();
    // A subagent's failure: no marker.
    h.hook("PostToolUseFailure", FOREIGN_PID, { tool_use_id: "s", agent_id: "a1" });
    expect(h.wire().toolErrorAt).toBeNull();
    const at = h.clock.wall + 10;
    h.hook("PostToolUseFailure", FOREIGN_PID, { tool_use_id: "t1", prompt_id: "w1" });
    expect(h.wire().toolErrorAt).toBe(new Date(at).toISOString());
    // After the turn's Stop, a late failure of the same prompt leaves it alone.
    h.hook("Stop", FOREIGN_PID, { prompt_id: "w1" });
    h.hook("PostToolUseFailure", FOREIGN_PID, { tool_use_id: "t2", prompt_id: "w1" });
    expect(h.wire().toolErrorAt).toBe(new Date(at).toISOString());
  });

  it("poll rows alone move the writer state, with grace", () => {
    const rows = (writer: string) => [
      { pid: CLAUDE_PID, status: "idle" },
      { pid: FOREIGN_PID, status: writer },
    ];
    h.poll(rows("busy"));
    expect(h.wire().state).toBe("working");
    h.poll(rows("idle"));
    expect(h.wire().state).toBe("idle");
    // A poll that started before the writer's last state hook does not move it.
    const early = h.at();
    h.hook("UserPromptSubmit", FOREIGN_PID);
    h.poll(rows("idle"), early);
    expect(h.wire().state).toBe("working");
  });

  it("host state wins while the host works", () => {
    h.hook("SessionStart", FOREIGN_PID);
    h.hook("UserPromptSubmit", FOREIGN_PID);
    turn("started");
    h.hook("Stop", FOREIGN_PID);
    expect(h.wire().state).toBe("working");
    turn("ended");
    expect(h.wire().state).toBe("idle");
  });

  it("the overlay is dropped when the writer is gone", () => {
    h.hook("SessionStart", FOREIGN_PID);
    h.hook("UserPromptSubmit", FOREIGN_PID);
    h.hook("SessionEnd", FOREIGN_PID);
    expect(h.wire().state).toBe("idle");
    h.hook("UserPromptSubmit", FOREIGN_PID);
    expect(h.wire().state).toBe("working");
    h.dead.add(FOREIGN_PID);
    h.probe([[FOREIGN_PID, false]]);
    expect(h.wire()).toMatchObject({ state: "idle", warning: null });
    h.dead.delete(FOREIGN_PID);
    h.hook("UserPromptSubmit", FOREIGN_PID);
    expect(h.wire().state).toBe("working");
    h.poll([{ pid: CLAUDE_PID }]);
    expect(h.wire().state).toBe("idle");
  });

  it("a live foreign PID's hook without a SessionStart adopts it; a dead one is ignored", () => {
    h.hook("UserPromptSubmit", FOREIGN_PID);
    expect(h.wire()).toMatchObject({ state: "working", warning: "second_writer" });
    const other = setup([stored({ origin: "hub" })]);
    continued(other);
    other.dead.add(FOREIGN_PID);
    other.hook("UserPromptSubmit", FOREIGN_PID);
    expect(other.wire()).toMatchObject({ state: "idle", warning: null });
  });

  it("an agreeing busy poll after the grace keeps the hook-set tool", () => {
    h.hook("SessionStart", FOREIGN_PID);
    h.hook("PreToolUse", FOREIGN_PID, { tool_name: "Bash", tool_use_id: "t1" });
    h.clock.mono += 5_000;
    h.poll([
      { pid: CLAUDE_PID, status: "idle" },
      { pid: FOREIGN_PID, status: "busy" },
    ]);
    expect(h.wire().activity).toMatchObject({ kind: "running", tool: "Bash" });
  });

  it("a late prompt hook with the stopped prompt_id leaves the wire idle", () => {
    h.hook("SessionStart", FOREIGN_PID);
    h.hook("UserPromptSubmit", FOREIGN_PID, { prompt_id: "p1" });
    h.hook("Stop", FOREIGN_PID, { prompt_id: "p1" });
    h.hook("UserPromptSubmit", FOREIGN_PID, { prompt_id: "p1" });
    expect(h.wire().state).toBe("idle");
    h.hook("UserPromptSubmit", FOREIGN_PID, { prompt_id: "p2" });
    expect(h.wire().state).toBe("working");
  });

  it("HL4 drops the overlay", () => {
    h.hook("UserPromptSubmit", FOREIGN_PID);
    h.host(exiting);
    expect(h.wire()).toMatchObject({ state: "asleep", warning: null });
  });

  it("X1 (two polls without the session) drops the overlay", () => {
    h.hook("UserPromptSubmit", FOREIGN_PID);
    h.host({ t: "link_lost", hostAlive: true });
    h.poll([]);
    h.poll([]);
    expect(h.wire()).toMatchObject({ live: false, warning: null });
    expect(h.wire().state).not.toBe("working");
  });

  it("a poll row alone that moves the writer state emits session.updated", () => {
    const rows = (writer: string) => [
      { pid: CLAUDE_PID, status: "idle" },
      { pid: FOREIGN_PID, status: writer },
    ];
    h.poll(rows("idle"));
    const changes = updates(h.poll(rows("busy")));
    expect(changes).toHaveLength(1);
    expect(changes[0]?.session).toMatchObject({ state: "working" });
  });

  it("subagent hooks do not change the writer state", () => {
    h.hook("SessionStart", FOREIGN_PID);
    h.hook("PreToolUse", FOREIGN_PID, { tool_name: "Bash", tool_use_id: "t2", agent_id: "a1" });
    expect(h.wire().state).toBe("idle");
  });
});
