/**
 * FB-88 follow-up: a process that starts, does no work and ends leaves the roster as it was
 * before it. The IDE plugin starts a short `claude` for the session of an old tab: it must not
 * bring a removed session back (rule (c) is gone) and must not move `lastActivityAt` (so the
 * 24 h window and the list order) or `stateSince` (the sleep sweep). Work is a state of working
 * or waiting (a prompt, a tool, a permission, a question) or a launch or continue by the hub.
 */
import { Membership } from "@agent-hub/core/internal/domain/membership";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import { describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import type { HookMeta } from "./hook-ingress/meta.ts";
import type { Change } from "./sessions.ts";

const H = 3_600_000;
const NOW = Date.parse("2026-12-18T10:21:41.000Z");
const S1 = "6a8ea995-1111-4111-8111-111111111111";
const OLD_PID = 500;
const NEW_PID = 777;
const WINDOW = 24 * H;

function setup(overrides: Partial<SessionRecord> = {}, known = true) {
  const dead = new Set<number>();
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    isAlive: (pid) => !dead.has(pid),
    hookGraceMs: 1000,
    rosterWindowMs: WINDOW,
    membership: new Membership({ realpath: (path) => path }),
  });
  const clock = { wall: NOW, mono: 10_000 };
  const at = () => {
    clock.wall += 10;
    clock.mono += 10;
    return { wall: clock.wall, mono: clock.mono };
  };
  // A PhpStorm session of an old tab: asleep, last worked on 2 days ago.
  const stored: SessionRecord = {
    sessionId: S1,
    projectId: "prj_A",
    cwd: "/w/a",
    relativeCwd: "",
    title: null,
    origin: "plugin",
    kind: "interactive",
    state: "asleep",
    stateSince: NOW - 48 * H,
    waitingFor: null,
    activityKind: "idle",
    activitySince: NOW - 48 * H,
    currentTool: null,
    live: false,
    pid: OLD_PID,
    backgroundId: null,
    provider: "claude",
    backgroundState: null,
    holder: "none",
    endReason: null,
    removedAt: NOW - 40 * H,
    firstSeenAt: NOW - 72 * H,
    startedAt: NOW - 72 * H,
    lastActivityAt: NOW - 48 * H,
    lastHookAt: NOW - 48 * H,
    alert: null,
    alertAt: null,
    lastTurnEndAt: NOW - 48 * H,
    seenTurnEndAt: NOW - 48 * H,
    prompted: true,
    warning: null,
    updatedAt: NOW - 40 * H,
    ...overrides,
  };
  roster.load(known ? [stored] : [], NOW, []);
  const row = (pid: number, extra: Partial<AgentRow> = {}): AgentRow =>
    ({
      cwd: "/w/a",
      kind: "interactive",
      startedAt: NOW,
      pid,
      sessionId: S1,
      status: "idle",
      ...extra,
    }) as AgentRow;
  const api = {
    roster,
    dead,
    poll: (rows: AgentRow[]): Change[] => {
      const startedAt = at();
      return roster.apply({ kind: "poll", rows, startedAt, endedAt: at() });
    },
    hook: (event: string, pid: number, extra: Partial<HookMeta> = {}): Change[] =>
      roster.apply({
        kind: "hook",
        event: event as never,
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
    row,
    /** The process is gone: the poll no longer lists it and its pid is dead. */
    goneByPoll: (pid: number): Change[] => {
      dead.add(pid);
      return api.poll([]);
    },
    inRoster: (): boolean => roster.rosterSessions(clock.wall + 1).some((s) => s.sessionId === S1),
  };
  return api;
}

const count = (changes: Change[], event: "added" | "updated") =>
  changes.filter((c) => c.kind === "session" && c.event === event).length;
const removedEvents = (changes: Change[]) => changes.filter((c) => c.kind === "removed").length;

describe("a removed session: a start with no work leaves it removed", () => {
  const OLD = NOW - 48 * H;
  const check = (h: ReturnType<typeof setup>) => {
    expect(h.record()).toMatchObject({ removedAt: NOW - 40 * H, lastActivityAt: OLD, live: false });
    expect(h.record().stateSince).toBe(OLD);
    expect(h.inRoster()).toBe(false);
  };

  it("hook path: SessionStart resume then SessionEnd, no session.added", () => {
    const h = setup();
    const start = h.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    expect(count(start, "added")).toBe(0);
    expect(h.record()).toMatchObject({ removedAt: NOW - 40 * H, live: true, pid: NEW_PID });
    const end = h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    expect(count(end, "added")).toBe(0);
    check(h);
  });

  it("poll-only: a row with a new pid, then the process is gone", () => {
    const h = setup();
    expect(count(h.poll([h.row(NEW_PID)]), "added")).toBe(0);
    expect(h.record()).toMatchObject({ live: true, removedAt: NOW - 40 * H });
    expect(count(h.goneByPoll(NEW_PID), "added")).toBe(0);
    check(h);
  });

  it("the poll sees the new pid first, then the hook start and end", () => {
    const h = setup();
    expect(count(h.poll([h.row(NEW_PID)]), "added")).toBe(0);
    expect(count(h.hook("SessionStart", NEW_PID, { source: "resume" } as never), "added")).toBe(0);
    h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    h.goneByPoll(NEW_PID);
    check(h);
  });

  it("the hook start comes first, then the poll row, then the end", () => {
    const h = setup();
    h.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    expect(count(h.poll([h.row(NEW_PID)]), "added")).toBe(0);
    h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    check(h);
  });

  it("a late SessionEnd of the ended process does not move the time either (H4)", () => {
    const h = setup();
    h.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    check(h);
  });

  it("the same start followed by a prompt brings it back and the end keeps the time", () => {
    const h = setup();
    h.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    expect(count(h.hook("UserPromptSubmit", NEW_PID), "added")).toBe(1);
    expect(h.record().removedAt).toBeNull();
    h.hook("Stop", NEW_PID);
    h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    expect(h.record().lastActivityAt).toBeGreaterThan(NOW);
    expect(h.inRoster()).toBe(true);
  });

  it("poll-only work (a busy row) brings it back", () => {
    const h = setup();
    expect(count(h.poll([h.row(NEW_PID, { status: "busy" })]), "added")).toBe(1);
    expect(h.record().removedAt).toBeNull();
    h.goneByPoll(NEW_PID);
    expect(h.record().lastActivityAt).toBeGreaterThan(NOW);
    expect(h.inRoster()).toBe(true);
  });

  it("a hub continue brings it back", () => {
    const h = setup();
    h.roster.expectHost(S1, { title: null, projectId: "prj_A" });
    const changes = h.roster.apply({
      kind: "host",
      sessionId: S1,
      at: { wall: NOW + 10, mono: 10_010 },
      frame: {
        t: "ready",
        v: 1,
        hostVersion: "0.1.0",
        sessionId: S1,
        pid: 900,
        claudePid: 901,
        projectRoot: "/w/a",
        cwd: "/w/a",
        origin: "continue",
        startedAt: new Date(NOW).toISOString(),
        state: "idle",
        waitingFor: null,
        permissionMode: null,
        model: null,
        pending: [],
        lastTurn: null,
      } as never,
    });
    expect(count(changes, "added")).toBe(1);
    expect(h.record().removedAt).toBeNull();
    expect(h.record().lastActivityAt).toBeGreaterThanOrEqual(NOW);
  });
});

describe("an unremoved session: a start with no work does not renew its window", () => {
  it("last active 3 days ago: visible while it runs, gone again after the end (hook path)", () => {
    const h = setup({ removedAt: null, lastActivityAt: NOW - 72 * H, stateSince: NOW - 72 * H });
    expect(h.inRoster()).toBe(false);
    expect(count(h.hook("SessionStart", NEW_PID, { source: "resume" } as never), "added")).toBe(1);
    expect(h.inRoster()).toBe(true);
    const end = h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    expect(removedEvents(end)).toBe(1);
    expect(h.record()).toMatchObject({ lastActivityAt: NOW - 72 * H, stateSince: NOW - 72 * H });
    expect(h.inRoster()).toBe(false);
  });

  it("the same through the poll only", () => {
    const h = setup({ removedAt: null, lastActivityAt: NOW - 72 * H, stateSince: NOW - 72 * H });
    expect(count(h.poll([h.row(NEW_PID)]), "added")).toBe(1);
    expect(h.inRoster()).toBe(true);
    expect(removedEvents(h.goneByPoll(NEW_PID))).toBe(1);
    expect(h.record().lastActivityAt).toBe(NOW - 72 * H);
    expect(h.inRoster()).toBe(false);
  });

  it("last active 2 h ago: stays, with its old lastActivityAt and no removal event", () => {
    const h = setup({ removedAt: null, lastActivityAt: NOW - 2 * H, stateSince: NOW - 2 * H });
    h.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    const end = h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    expect(removedEvents(end)).toBe(0);
    expect(h.record().lastActivityAt).toBe(NOW - 2 * H);
    expect(h.inRoster()).toBe(true);
  });

  it("a start that worked moves the time to the work", () => {
    const h = setup({ removedAt: null, lastActivityAt: NOW - 72 * H });
    h.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    h.hook("UserPromptSubmit", NEW_PID);
    h.hook("Stop", NEW_PID);
    const end = h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    expect(removedEvents(end)).toBe(0);
    expect(h.record().lastActivityAt).toBeGreaterThan(NOW);
    expect(h.inRoster()).toBe(true);
  });

  it("a start whose process does a tool call (any non-start hook) is work too", () => {
    const h = setup({ removedAt: null, lastActivityAt: NOW - 72 * H });
    h.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    h.hook("PostToolUse", NEW_PID, { tool_use_id: "t1", tool_name: "Bash" } as never);
    h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    expect(h.record().lastActivityAt).toBeGreaterThan(NOW);
  });
});

describe("late hooks and first sight", () => {
  it("a late work hook after the end (H4) moves the time: the process did work", () => {
    const h = setup({ removedAt: null, lastActivityAt: NOW - 72 * H });
    h.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    expect(h.inRoster()).toBe(false);
    expect(count(h.hook("Stop", NEW_PID), "added")).toBe(1);
    expect(h.record().lastActivityAt).toBeGreaterThan(NOW);
    expect(h.inRoster()).toBe(true);
  });

  it("a session first seen through a resume that did no work leaves with its process", () => {
    const h = setup({}, false);
    expect(count(h.hook("SessionStart", NEW_PID, { source: "resume" } as never), "added")).toBe(1);
    h.poll([h.row(NEW_PID)]);
    const end = h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    expect(removedEvents(end)).toBe(1);
    expect(h.inRoster()).toBe(false);
  });

  it("the same without a SessionEnd: gone by the poll, but not while its pid lives", () => {
    const h = setup({}, false);
    h.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    for (let i = 0; i < 5; i++) h.poll([]);
    expect(h.record().removedAt).toBeNull();
    const g = setup({}, false);
    g.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    g.dead.add(NEW_PID);
    for (let i = 0; i < 5; i++) g.poll([]);
    expect(g.record().live).toBe(false);
    expect(g.record().removedAt).not.toBeNull();
  });

  it("a session first seen through a resume that got a prompt stays", () => {
    const h = setup({}, false);
    h.hook("SessionStart", NEW_PID, { source: "resume" } as never);
    h.hook("UserPromptSubmit", NEW_PID);
    h.hook("Stop", NEW_PID);
    h.hook("SessionEnd", NEW_PID, { reason: "other" } as never);
    expect(h.record().removedAt).toBeNull();
    expect(h.inRoster()).toBe(true);
  });
});
