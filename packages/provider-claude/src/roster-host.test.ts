/**
 * Reducer rows HL1–HL4 and P1′ (E02 story 2, criteria 2, 5, 6, 7, 12; AD-43): host frames
 * drive state for hub-held sessions, `steer` follows the link, poll rows never give a hosted
 * session an origin or title, and shuffled hook/host interleavings end in the same state.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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
const ISO = new Date(T0).toISOString();

function setup() {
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
  return {
    roster,
    dead,
    clock,
    tick: at,
    host(frame: HostSignalFrame, sessionId = S1): Change[] {
      return roster.apply({ kind: "host", sessionId, frame, at: at() });
    },
    hook(
      event: HookEventName,
      meta: Partial<HookMeta> = {},
      pid: number | null = CLAUDE_PID,
    ): Change[] {
      return roster.apply({
        kind: "hook",
        event,
        meta: { session_id: S1, cwd: "/w/a", ...meta } as HookMeta,
        fields: [],
        pid,
        at: at(),
      });
    },
    poll(rows: Array<Partial<AgentRow>>): Change[] {
      const startedAt = at();
      return roster.apply({
        kind: "poll",
        rows: rows.map(
          (row) =>
            ({
              cwd: "/w/a",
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
    cwd: "/w/a",
    origin: "launch",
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

const background = (
  tasks: Array<{ id: string; type: string; passive?: boolean }>,
  ended: string[] = [],
): HostSignalFrame => ({ t: "background_tasks", tasks, ended, at: ISO });

const state = (
  s: "working" | "idle" | "waiting",
  waitingFor: string | null = null,
): HostSignalFrame => ({
  t: "state",
  state: s,
  waitingFor,
  at: ISO,
});
const turn = (
  phase: "started" | "ended",
  resultSubtype: string | null = null,
  isError: boolean | null = null,
): HostSignalFrame => ({
  t: "turn",
  phase,
  at: ISO,
  resultSubtype,
  isError,
  numTurns: null,
});

function sessionEvents(changes: Change[]) {
  return changes.flatMap((c) => (c.kind === "session" && c.event !== "none" ? [c] : []));
}

describe("roster: session host rows", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
  });

  it("HL1 creates a launched session: origin hub, holder host, the launch title, idle", () => {
    h.roster.expectHost(S1, { title: "Fix the build", projectId: "prj_A" });
    const changes = sessionEvents(h.host(ready()));
    expect(changes).toHaveLength(1);
    expect(changes[0]?.event).toBe("added");
    expect(Session.parse(changes[0]?.session)).toMatchObject({
      sessionId: S1,
      projectId: "prj_A",
      title: "Fix the build",
      origin: "hub",
      holder: "host",
      live: true,
      pid: CLAUDE_PID,
      state: "idle",
      steer: { message: true, interrupt: false, continue: false, stop: true, reason: null },
      warning: null,
    });
  });

  it("HL1 fixes a session a hook created first (origin unknown, holder none)", () => {
    h.roster.expectHost(S1, { title: null, projectId: "prj_A" });
    h.hook("SessionStart");
    expect(h.record()).toMatchObject({ origin: "unknown", holder: "none" });
    h.host(ready({ state: "working" }));
    expect(h.wire()).toMatchObject({
      origin: "hub",
      holder: "host",
      state: "working",
      title: null,
    });
  });

  it("HL1 with pending requests is waiting (permission prompt or question)", () => {
    const request = {
      t: "permission.request" as const,
      requestId: "r1",
      toolUseId: "toolu_1",
      toolName: "Bash",
      agentId: null,
      inputPreview: "{}",
      input: {},
      suggestions: null,
      decisionReason: null,
      at: ISO,
    };
    h.host(ready({ state: "waiting", waitingFor: "permission_prompt", pending: [request] }));
    expect(h.wire()).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
    h.host(ready({ state: "waiting", pending: [{ ...request, toolName: "AskUserQuestion" }] }));
    expect(h.wire()).toMatchObject({ state: "waiting", waitingFor: "question" });
  });

  it("HL2 follows host state and holds it against an earlier poll within the grace", () => {
    h.host(ready());
    h.host(turn("started"));
    h.host(state("working"));
    expect(h.wire()).toMatchObject({ state: "working", steer: { interrupt: true } });
    // A poll that saw the CLI idle right before does not move it back within the grace.
    h.poll([{ status: "idle" }]);
    expect(h.wire().state).toBe("working");
    h.host(state("waiting", "permission_prompt"));
    expect(h.wire()).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
    expect(h.roster.entry(S1)?.waitOwner).toBe("main");
  });

  it("HL3 ends an interrupted turn although no Stop or PostToolUse hook fires", () => {
    h.host(ready());
    h.hook("UserPromptSubmit");
    h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "toolu_1" });
    expect(h.wire()).toMatchObject({ state: "working", activity: { tool: "Bash" } });
    h.host(turn("ended", "error_during_execution"));
    expect(h.wire()).toMatchObject({ state: "idle", activity: { tool: null } });
    expect(h.roster.entry(S1)?.openTools.size).toBe(0);
  });

  it("FB-54: HL4 clears the pending background items", () => {
    h.host(ready());
    h.roster.entry(S1)?.background.set("b1", {
      id: "b1",
      kind: "shell",
      description: "x",
      since: 1,
      wakeAt: null,
    });
    h.host({ t: "exiting", reason: "stop_command", code: 0, at: ISO });
    expect(h.roster.entry(S1)?.background.size).toBe(0);
  });

  it("HL4 on exiting: not held, not live, asleep, continue offered; the CLI PID is tombstoned", () => {
    h.host(ready());
    const changes = sessionEvents(
      h.host({ t: "exiting", reason: "stop_command", code: 0, at: ISO }),
    );
    expect(changes.map((c) => c.event)).toEqual(["updated"]);
    expect(h.wire()).toMatchObject({
      holder: "none",
      live: false,
      state: "asleep",
      steer: { message: false, interrupt: false, continue: true, stop: false, reason: "not_live" },
    });
    // A late row and a late hook of the ended CLI do not revive it.
    h.poll([{ status: "busy" }]);
    h.hook("Stop");
    expect(h.wire()).toMatchObject({ live: false, state: "asleep" });
    expect(h.roster.hostView(S1)).toBeUndefined();
  });

  it("a lost link with the host alive only makes steer host_unreachable; with it gone it is HL4", () => {
    h.host(ready());
    h.host(state("working"));
    const lost = sessionEvents(h.host({ t: "link_lost", hostAlive: true }));
    expect(lost.map((c) => c.event)).toEqual(["updated"]);
    expect(h.wire()).toMatchObject({
      holder: "host",
      live: true,
      state: "working",
      steer: {
        message: false,
        interrupt: false,
        continue: false,
        stop: false,
        takeOver: false,
        reason: "host_unreachable",
      },
    });
    h.host({ t: "link_lost", hostAlive: false });
    expect(h.wire()).toMatchObject({ holder: "none", live: false, state: "asleep" });
  });

  it("HL2/HL3 do nothing for a session no host holds", () => {
    h.hook("SessionStart");
    h.host(state("working"));
    h.host(turn("ended"));
    expect(h.wire()).toMatchObject({ holder: "none", state: "idle", origin: "unknown" });
  });

  it("P1′: poll rows never give an expected or hosted session an origin or a title", () => {
    h.roster.expectHost(S1, { title: null, projectId: "prj_A" });
    h.poll([{ name: "random-name-c6" }]);
    expect(h.record()).toMatchObject({ origin: "unknown", title: null });
    h.host(ready());
    h.poll([{ name: "random-name-a7", status: "busy" }]);
    expect(h.wire()).toMatchObject({ origin: "hub", title: null, holder: "host" });

    // With a launch title, it stays the title.
    const other = setup();
    other.roster.expectHost(S1, { title: "Mine", projectId: "prj_A" });
    other.host(ready());
    other.poll([{ name: "random-name" }]);
    expect(other.wire()).toMatchObject({ title: "Mine", origin: "hub" });
  });

  it("E01 rows are unchanged for a session without a host", () => {
    h.poll([{ name: "terminal session", pid: 100 }]);
    expect(h.wire()).toMatchObject({ origin: "cli", title: null, holder: "none" });
  });

  it("holder host survives hooks and a registry entry naming its PID", () => {
    h.host(ready());
    h.hook("UserPromptSubmit");
    h.apply({
      kind: "registry",
      entries: [{ pid: CLAUDE_PID, sessionId: S1, ownerPid: 5 }],
      swttch: "ok",
      at: { wall: T0 + 50_000, mono: 60_000 },
    });
    expect(h.wire()).toMatchObject({ holder: "host", origin: "hub" });
  });

  it("a repeated ready with the same state (a relink) is no activity and emits no change", () => {
    h.host(ready({ state: "idle" }));
    const before = { ...h.record() };
    h.clock.wall += 60_000;
    const changes = h.host(ready({ state: "idle" }));
    expect(changes).toEqual([]);
    expect(h.record().lastActivityAt).toBe(before.lastActivityAt);
    // A relink that changes the state does move it.
    h.host(ready({ state: "working" }));
    expect(h.record().lastActivityAt).toBeGreaterThan(before.lastActivityAt);
  });

  it("load turns a stored host holder without an open hosts row into none", () => {
    h.host(ready());
    const stored = { ...h.record() };
    const fresh = setup();
    fresh.roster.load([stored], T0);
    expect(fresh.wire()).toMatchObject({
      holder: "none",
      origin: "hub",
      live: true,
      steer: { message: false, reason: "host_unreachable" },
    });
  });

  it("load keeps a stored host holder with an open hosts row as a held, unlinked host (story 2.3)", () => {
    h.host(ready({ state: "idle" }));
    h.host(state("working"));
    const stored = { ...h.record() };
    const fresh = setup();
    fresh.roster.load([stored], T0, [{ sessionId: S1, hostPid: HOST_PID, claudePid: CLAUDE_PID }]);
    expect(fresh.wire()).toMatchObject({
      holder: "host",
      origin: "hub",
      live: true,
      state: "working",
      steer: { message: false, stop: false, reason: "host_unreachable" },
    });
    expect(fresh.roster.hostView(S1)).toMatchObject({
      held: true,
      linked: false,
      hostPid: HOST_PID,
    });
    expect(fresh.roster.heldHostCount()).toBe(1);
    // HL1 of the watcher's link: real state, pending → waiting, steerable again.
    fresh.host(
      ready({
        state: "waiting",
        waitingFor: "permission_prompt",
        pending: [
          {
            t: "permission.request",
            requestId: "r1",
            toolUseId: "toolu_1",
            toolName: "Bash",
            agentId: null,
            inputPreview: "{}",
            input: {},
            suggestions: null,
            decisionReason: null,
            at: ISO,
          },
        ],
      }),
    );
    expect(fresh.wire()).toMatchObject({
      holder: "host",
      state: "waiting",
      waitingFor: "permission_prompt",
      steer: { message: true, interrupt: true, stop: true, reason: null },
    });
  });

  it("a loaded unlinked host that is gone ends its session as asleep (HL4)", () => {
    h.host(ready());
    const stored = { ...h.record() };
    const fresh = setup();
    fresh.roster.load([stored], T0, [{ sessionId: S1, hostPid: HOST_PID, claudePid: CLAUDE_PID }]);
    fresh.host({ t: "link_lost", hostAlive: false });
    expect(fresh.wire()).toMatchObject({
      holder: "none",
      live: false,
      state: "asleep",
      steer: { continue: true, reason: "not_live" },
    });
    expect(fresh.roster.heldHostCount()).toBe(0);
  });

  it("load ignores an open hosts row of a session stored not live or held by none", () => {
    h.host(ready());
    const stored = { ...h.record(), live: false };
    const fresh = setup();
    fresh.roster.load([stored], T0, [{ sessionId: S1, hostPid: HOST_PID, claudePid: CLAUDE_PID }]);
    expect(fresh.wire()).toMatchObject({ holder: "none", live: false });
    expect(fresh.roster.hostView(S1)).toBeUndefined();
  });

  it("after load, a hub session without a title takes none from poll rows (P1′ without a view)", () => {
    h.host(ready());
    const stored = { ...h.record(), title: null };
    const fresh = setup();
    fresh.roster.load([stored], T0);
    fresh.poll([{ name: "random-name-e4" }]);
    expect(fresh.wire()).toMatchObject({ origin: "hub", title: null });
  });

  it("an unlinked host whose session goes not-live by a row is forgotten (count, revival)", () => {
    h.host(ready());
    h.host({ t: "link_lost", hostAlive: true });
    expect(h.roster.heldHostCount()).toBe(1);
    // The CLI dies under the unreachable host: two polls without it make it gone (X1).
    h.dead.add(CLAUDE_PID);
    h.poll([]);
    expect(h.wire()).toMatchObject({ live: false, holder: "none" });
    expect(h.roster.heldHostCount()).toBe(0);
    expect(h.roster.hostView(S1)).toBeUndefined();
    // A later revival (e.g. resumed elsewhere) is an ordinary session: holder none.
    h.dead.delete(CLAUDE_PID);
    h.poll([{ status: "busy" }]);
    expect(h.wire()).toMatchObject({
      live: true,
      holder: "none",
      origin: "hub",
      steer: { reason: "host_unreachable" },
    });

    // The same through SessionEnd (H15).
    const other = setup();
    other.host(ready());
    other.host({ t: "link_lost", hostAlive: true });
    other.hook("SessionEnd", { reason: "other" });
    expect(other.roster.heldHostCount()).toBe(0);
    expect(other.roster.hostView(S1)).toBeUndefined();
  });

  it("shuffled hook and host interleavings end in the same state (seeded)", () => {
    const hooks: Array<(x: ReturnType<typeof setup>) => void> = [
      (x) => x.hook("SessionStart"),
      (x) => x.hook("UserPromptSubmit"),
      (x) => x.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "toolu_1" }),
      (x) => x.hook("PostToolUse", { tool_name: "Bash", tool_use_id: "toolu_1" }),
      (x) => x.hook("Stop"),
    ];
    const hostFrames: Array<(x: ReturnType<typeof setup>) => void> = [
      (x) => x.host(ready()),
      (x) => x.host(turn("started")),
      (x) => x.host(state("working")),
      (x) => x.host(turn("ended", "success")),
      (x) => x.host(state("idle")),
    ];
    let seed = 0x2b0e;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const finals = new Set<string>();
    for (let run = 0; run < 60; run += 1) {
      const x = setup();
      x.roster.expectHost(S1, { title: "Launch", projectId: "prj_A" });
      let i = 0;
      let j = 0;
      while (i < hooks.length || j < hostFrames.length) {
        const takeHook = j >= hostFrames.length || (i < hooks.length && random() < 0.5);
        if (takeHook) (hooks[i++] as (y: typeof x) => void)(x);
        else (hostFrames[j++] as (y: typeof x) => void)(x);
      }
      const w = x.wire();
      finals.add(
        JSON.stringify({
          state: w.state,
          live: w.live,
          holder: w.holder,
          origin: w.origin,
          title: w.title,
          pid: w.pid,
          tool: w.activity.tool,
          steer: w.steer,
          openTools: x.roster.entry(S1)?.openTools.size,
        }),
      );
    }
    expect([...finals]).toEqual([
      JSON.stringify({
        state: "idle",
        live: true,
        holder: "host",
        origin: "hub",
        title: "Launch",
        pid: CLAUDE_PID,
        tool: null,
        steer: {
          message: true,
          interrupt: false,
          continue: false,
          stop: true,
          takeOver: false,
          model: false,
          effort: false,
          settingsReason: "host_too_old",
          permissionMode: true,
          permissionModeReason: null,
          reason: null,
        },
        openTools: 0,
      }),
    ]);
  });
});

/** The recorded interrupt (OQ-E02-1): the turn the hub interrupted ends with this subtype. */
const INTERRUPT_FIXTURE = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../core/fixtures/claude-2.1.333/host/interrupt-while-pending.json",
        import.meta.url,
      ),
    ),
    "utf8",
  ),
) as { turnResultSubtype: string; idleAfterMs: number };

describe("roster: rows A2/A3 for host sessions (AD-58)", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
    h.host(ready());
    h.host(turn("started"));
  });

  it("A2: a turn ended with an error sets alert turn_error with alertAt; session.updated, no attention", () => {
    const changes = h.host(turn("ended", "error_max_turns", true));
    expect(h.record()).toMatchObject({ state: "idle", alert: "turn_error", alertAt: h.clock.wall });
    expect(changes.map((c) => c.kind)).toEqual(["session"]);
    const [change] = sessionEvents(changes);
    expect(change?.event).toBe("updated");
    expect(Session.parse(change?.session)).toMatchObject({
      alert: "turn_error",
      alertAt: new Date(h.clock.wall).toISOString(),
      attentionCount: 0,
      artifactCount: 0,
    });
  });

  it("A2: an error_during_execution end without a hub interrupt is an error", () => {
    h.host(turn("ended", INTERRUPT_FIXTURE.turnResultSubtype, true));
    expect(h.wire().alert).toBe("turn_error");
  });

  it("A2: success, a null isError and an interrupted subtype set no alert", () => {
    h.host(turn("ended", "success", false));
    h.host(turn("started"));
    h.host(turn("ended", "error_max_turns", null));
    h.host(turn("started"));
    h.host(turn("ended", "interrupted", true));
    expect(h.wire()).toMatchObject({ alert: null, alertAt: null });
  });

  it("A2: the recorded interrupt after expectInterrupt sets no alert, and the guard lasts one turn", () => {
    expect(INTERRUPT_FIXTURE.turnResultSubtype).toBe("error_during_execution");
    h.roster.expectInterrupt(S1);
    const changes = h.host(turn("ended", INTERRUPT_FIXTURE.turnResultSubtype, true));
    expect(h.wire()).toMatchObject({ state: "idle", alert: null, alertAt: null });
    expect(sessionEvents(changes).every((c) => c.session.alert === null)).toBe(true);
    expect(h.roster.entry(S1)?.hubInterrupt).toBe(false);
    // The next turn's error is an error again.
    h.host(turn("started"));
    h.host(turn("ended", INTERRUPT_FIXTURE.turnResultSubtype, true));
    expect(h.wire().alert).toBe("turn_error");
  });

  it("A2: the hub interrupt guard covers only error_during_execution", () => {
    h.roster.expectInterrupt(S1);
    h.host(turn("ended", "error_max_turns", true));
    expect(h.wire().alert).toBe("turn_error");
  });

  it("A2: expectInterrupt emits no change and a turn start clears the guard", () => {
    h.roster.expectInterrupt(S1);
    expect(h.roster.entry(S1)?.hubInterrupt).toBe(true);
    h.host(turn("started"));
    expect(h.roster.entry(S1)?.hubInterrupt).toBe(false);
    h.host(turn("ended", INTERRUPT_FIXTURE.turnResultSubtype, true));
    expect(h.wire().alert).toBe("turn_error");
    h.roster.expectInterrupt("unknown-session"); // no entry: nothing happens
  });

  it("A2: not for a session no host holds", () => {
    const other = setup();
    other.hook("SessionStart");
    other.host(turn("ended", "error_max_turns", true));
    expect(other.record()).toMatchObject({ alert: null, alertAt: null });
  });

  it("A3: a host turn start clears the alert (session.updated)", () => {
    h.host(turn("ended", "error_max_turns", true));
    const changes = sessionEvents(h.host(turn("started")));
    expect(changes).toHaveLength(1);
    expect(changes[0]?.session).toMatchObject({ alert: null, alertAt: null, state: "working" });
    expect(h.record()).toMatchObject({ alert: null, alertAt: null });
  });

  it("A3: a UserPromptSubmit on a host session clears the alert too", () => {
    h.host(turn("ended", "error_max_turns", true));
    h.hook("UserPromptSubmit", { prompt_id: "p2" });
    expect(h.wire()).toMatchObject({ alert: null, alertAt: null });
  });
});

describe("FB-80 background tasks from the host stream", () => {
  const bash = (id: string) => ({
    id,
    type: "shell" as const,
    description: `invented ${id}`,
  });
  const started = (t: ReturnType<typeof setup>, id: string) =>
    t.roster.apply({
      kind: "hook",
      event: "PostToolUse",
      meta: { session_id: S1, cwd: "/w/a" } as HookMeta,
      fields: [],
      background: { started: bash(id) },
      pid: CLAUDE_PID,
      at: t.tick(),
    });
  const stopped = (t: ReturnType<typeof setup>, ids: string[]) =>
    t.roster.apply({
      kind: "hook",
      event: "Stop",
      meta: { session_id: S1, cwd: "/w/a" } as HookMeta,
      fields: [],
      background: { snapshot: ids.map(bash) },
      pid: CLAUDE_PID,
      at: t.tick(),
    });
  const ids = (t: ReturnType<typeof setup>) =>
    t.roster.wireSession(S1)?.backgroundTasks?.map((item) => item.id) ?? [];
  const held = () => {
    const t = setup();
    t.host(ready({ state: "idle" }));
    return t;
  };

  it("drops an ended task at once and leaves the waiting state", () => {
    const t = held();
    started(t, "b1");
    stopped(t, ["b1"]);
    expect(t.roster.wireSession(S1)?.activity.kind).toBe("waiting_background");
    const changes = t.host(background([], ["b1"]));
    expect(sessionEvents(changes)).toHaveLength(1);
    expect(ids(t)).toEqual([]);
    expect(t.roster.wireSession(S1)?.activity.kind).toBe("idle");
  });

  it("does not let a late hook bring an ended task back", () => {
    const t = held();
    t.host(background([], ["b1", "b2"]));
    started(t, "b1");
    stopped(t, ["b2", "b3"]);
    expect(ids(t)).toEqual(["b3"]);
  });

  it("takes the live list, keeps what the hooks know and adds only the agent's own tasks", () => {
    const t = held();
    started(t, "b1");
    t.host(
      background([
        { id: "b1", type: "local_bash" },
        { id: "m1", type: "monitor" },
        { id: "p1", type: "local_bash", passive: true },
        { id: "a1", type: "local_agent" },
      ]),
    );
    expect(t.roster.wireSession(S1)?.backgroundTasks).toMatchObject([
      { id: "b1", kind: "shell", description: "invented b1" },
      { id: "m1", kind: "monitor", description: "" },
    ]);
    // The hook read after the stream gives the description.
    started(t, "m1");
    expect(t.roster.wireSession(S1)?.backgroundTasks?.[1]?.description).toBe("invented m1");
    t.host(background([{ id: "m1", type: "monitor" }], ["b1"]));
    expect(ids(t)).toEqual(["m1"]);
  });

  it("leaves a scheduled wake and a task the stream never named", () => {
    const t = held();
    stopped(t, ["other"]);
    t.roster.apply({
      kind: "hook",
      event: "PostToolUse",
      meta: { session_id: S1, cwd: "/w/a" } as HookMeta,
      fields: [],
      background: { started: { id: "w1", type: "wakeup", description: "" } },
      pid: CLAUDE_PID,
      at: { wall: T0 + 1000, mono: 11_000 },
    });
    t.host(background([], ["b9"]));
    expect(ids(t)).toEqual(["other", "w1"]);
  });

  it("is ignored for a session no host holds", () => {
    const t = setup();
    t.hook("SessionStart");
    started(t, "b1");
    expect(t.host(background([], ["b1"]))).toEqual([]);
    expect(ids(t)).toEqual(["b1"]);
  });
});
