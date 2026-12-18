/**
 * FB-88: the user's removal holds until the session really works again. A relink of a
 * still-running idle host (after a core restart) and a poll of the same idle process keep it;
 * a hub launch or continue, a working or waiting session, a new process, or R1 clear it.
 */
import type { ReadyFrame } from "@agent-hub/contract/host";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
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

function setup() {
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    isAlive: () => true,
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
  };
  roster.load([stored], T0);
  return {
    roster,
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
    hook: (event: "SessionStart" | "UserPromptSubmit", pid: number): Change[] =>
      roster.apply({
        kind: "hook",
        event,
        meta: { hook_event_name: event, session_id: S1, cwd: "/w/a", prompt_id: "p1" } as HookMeta,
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

  it("(c) a poll row with a different pid, or a SessionStart, clears it", () => {
    expect(added(h.poll({ pid: 777 }))).toBe(1);
    expect(h.record().removedAt).toBeNull();
    const s = setup();
    expect(added(s.hook("SessionStart", 778))).toBe(1);
    expect(s.record().removedAt).toBeNull();
  });
});
