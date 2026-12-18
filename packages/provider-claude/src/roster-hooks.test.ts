/**
 * The roster's hook path (criteria 5, 6, 7, 9, 10, 11): rows H1–H14 of the arch-epic
 * transition table, the H3/H4/H5 PID guards, P4 and P7 after hooks, outside hooks leaving no
 * trace, the tool-based activity, and shuffled replays of hook sequences.
 */
import { readFileSync } from "node:fs";
import { Session } from "@agent-hub/contract";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { createLogger } from "@agent-hub/core/internal/log";
import { beforeEach, describe, expect, it } from "vitest";
import {
  claudeRoster,
  type ClaudeRoster as Roster,
} from "../../core/test/support/claude-roster.ts";
import {
  endState,
  mulberry32,
  replayInOrder,
  replayShuffled,
  type TimedHook,
} from "../../core/test/support/hook-replay.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import {
  HOOK_META_FIELDS,
  type HookEventName,
  type HookMeta,
  parseHookMeta,
  REDACTED,
} from "./hook-ingress/meta.ts";
import { type Change, CLOSED_TOOL_IDS_MAX } from "./sessions.ts";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const OUTSIDE = "99999999-9999-4999-8999-999999999999";
const PID = 4242;
const NEW_PID = 5151;
const DEAD_PID = 6666;

interface Harness {
  roster: Roster;
  dead: Set<number>;
  logLines: string[];
  clock: { wall: number; mono: number };
  advance(ms: number): void;
  /** Row P5′: whether the attention domain reports an open question. */
  question: { open: boolean };
  hook(
    event: HookEventName,
    meta?: Partial<HookMeta>,
    options?: {
      pid?: number | null;
      fields?: string[];
      subagent?: NonNullable<Parameters<Roster["apply"]>[0] & { kind: "hook" }>["subagent"];
    },
  ): Change[];
  poll(rows: AgentRow[], options?: { startMono?: number }): Change[];
  record(): ReturnType<Roster["entry"]> extends infer E ? NonNullable<E>["record"] : never;
  wire(): Session;
}

function setup(): Harness {
  const roots = [
    { projectId: "prj_A", rootPath: "/w/a" },
    { projectId: "prj_B", rootPath: "/w/b" },
  ];
  const dead = new Set<number>([DEAD_PID]);
  const logLines: string[] = [];
  const question = { open: false };
  const roster = claudeRoster({
    roots: () => roots,
    isAlive: (pid) => !dead.has(pid),
    hookGraceMs: 1000,
    rosterWindowMs: 48 * HOUR,
    hasOpenQuestion: () => question.open,
    membership: new Membership({ realpath: (path) => path }),
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
  });
  const clock = { wall: T0, mono: 10_000 };
  const advance = (ms: number) => {
    clock.wall += ms;
    clock.mono += ms;
  };
  return {
    roster,
    dead,
    logLines,
    clock,
    advance,
    question,
    hook(event, meta = {}, options = {}) {
      const full: HookMeta = { hook_event_name: event, session_id: S1, cwd: "/w/a", ...meta };
      const changes = roster.apply({
        kind: "hook",
        event,
        meta: full,
        fields: options.fields ?? Object.keys(full),
        pid: options.pid === undefined ? PID : options.pid,
        at: { wall: clock.wall, mono: clock.mono },
        ...(options.subagent && { subagent: options.subagent }),
      });
      advance(10);
      return changes;
    },
    poll(rows, options = {}) {
      const startMono = options.startMono ?? clock.mono;
      const changes = roster.apply({
        kind: "poll",
        rows,
        startedAt: { wall: clock.wall, mono: startMono },
        endedAt: { wall: clock.wall + 100, mono: clock.mono + 100 },
      });
      advance(200);
      return changes;
    },
    record() {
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

function sessionChanges(changes: Change[]) {
  return changes.flatMap((c) => (c.kind === "session" ? [c] : []));
}

function kinds(changes: Change[]): string[] {
  return changes.map((c) => (c.kind === "session" ? `session:${c.event}` : c.kind));
}

function activity(h: Harness): [string, string | null] {
  const r = h.record();
  return [r.activityKind, r.currentTool];
}

describe("roster reducer: hook path", () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  describe("membership (criterion 5)", () => {
    it("drops a hook from outside every root for an unknown session: no change at all", () => {
      for (const event of ["SessionStart", "PreToolUse", "Notification", "Stop"] as const) {
        expect(h.hook(event, { session_id: OUTSIDE, cwd: "/elsewhere/x" })).toEqual([]);
      }
      expect(h.hook("PreToolUse", { session_id: OUTSIDE, cwd: undefined })).toEqual([]);
      expect(h.roster.size).toBe(0);
      expect(h.roster.health.lastHookAt).toBeNull();
      expect(h.roster.lastHookWall).toBeNull();
      expect(h.logLines).toEqual([]);
    });

    it("applies a hook of a known session whatever its cwd", () => {
      h.hook("SessionStart");
      const changes = h.hook("UserPromptSubmit", { cwd: "/elsewhere", prompt_id: "p1" });
      expect(h.record()).toMatchObject({ state: "working", cwd: "/w/a", projectId: "prj_A" });
      expect(kinds(changes)).toEqual(["session:updated", "hookSeen"]);
    });

    it("admits a subfolder hook into its project", () => {
      h.hook("SessionStart", { cwd: "/w/b/deep/er" });
      expect(h.record()).toMatchObject({ projectId: "prj_B", relativeCwd: "deep/er" });
    });
  });

  describe("H1 / H2 SessionStart (criterion 6)", () => {
    it("H1 creates an unknown session live and idle with origin unknown and the header PID", () => {
      const changes = h.hook("SessionStart", { source: "startup", session_title: "  Fix it  " });
      expect(kinds(changes)).toEqual(["session:added", "hookSeen"]);
      const session = Session.parse(sessionChanges(changes)[0]?.session);
      expect(session).toMatchObject({
        sessionId: S1,
        projectId: "prj_A",
        title: "Fix it",
        origin: "unknown",
        holder: "none",
        state: "idle",
        waitingFor: null,
        activity: { kind: "idle", tool: null },
        live: true,
        pid: PID,
        startedAt: null,
        lastActivityAt: new Date(T0).toISOString(),
        endReason: null,
      });
      expect(h.record().lastHookAt).toBe(T0);
      expect(h.roster.health.lastHookAt).toBe(new Date(T0).toISOString());
      expect(h.roster.entry(S1)?.lastStateHookMono).toBe(10_000);
    });

    it("H1 creates even without a PID header", () => {
      h.hook("SessionStart", {}, { pid: null });
      expect(h.record()).toMatchObject({ live: true, state: "idle", pid: null });
    });

    it("H1 revives a session that is not live: new PID, idle, a clean slate (a removal stays: no work yet)", () => {
      h.hook("SessionStart");
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "t1", prompt_id: "p1" });
      const entry = h.roster.entry(S1);
      if (!entry) throw new Error("no entry");
      entry.record.live = false;
      entry.record.state = "asleep";
      entry.record.endReason = "other";
      entry.record.removedAt = T0;
      entry.waitOwner = MAIN;
      h.hook("SessionStart", { source: "resume" }, { pid: NEW_PID });
      expect(h.record()).toMatchObject({
        live: true,
        state: "idle",
        pid: NEW_PID,
        endReason: null,
        removedAt: T0,
        activityKind: "idle",
      });
      expect(entry.openTools.size).toBe(0);
      expect(entry.waitOwner).toBeNull();
    });

    it("H2 on a live session updates the PID and title only", () => {
      h.hook("SessionStart");
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      const changes = h.hook(
        "SessionStart",
        { source: "compact", session_title: "New" },
        { pid: NEW_PID },
      );
      expect(h.wire()).toMatchObject({ state: "working", pid: NEW_PID, title: "New" });
      expect(h.record().title).toBeNull();
      expect(kinds(changes)).toEqual(["session:updated", "hookSeen"]);
      h.hook("SessionStart", {}, { pid: null });
      expect(h.record().pid).toBe(NEW_PID);
    });
  });

  describe("H3 / H4 / H5 guards (criterion 11)", () => {
    it("H3 creates an unknown session from any hook with a live PID, then applies the row", () => {
      const changes = h.hook("PreToolUse", {
        tool_name: "Read",
        tool_use_id: "t1",
        prompt_id: "p1",
      });
      expect(kinds(changes)).toEqual(["session:added", "hookSeen"]);
      expect(h.record()).toMatchObject({
        origin: "unknown",
        live: true,
        state: "working",
        activityKind: "searching",
        currentTool: "Read",
        pid: PID,
      });
    });

    it("H3 needs a live header PID; a dead or missing one creates nothing (the hook is still counted)", () => {
      expect(kinds(h.hook("UserPromptSubmit", {}, { pid: DEAD_PID }))).toEqual(["hookSeen"]);
      expect(kinds(h.hook("UserPromptSubmit", {}, { pid: null }))).toEqual(["hookSeen"]);
      expect(h.roster.size).toBe(0);
      expect(h.roster.lastHookWall).not.toBeNull();
    });

    it("SessionEnd never creates a session", () => {
      expect(kinds(h.hook("SessionEnd", { reason: "other" }))).toEqual(["hookSeen"]);
      expect(h.roster.size).toBe(0);
    });

    it("P4: the next poll row sets the origin of a hook-created session and its startedAt", () => {
      h.hook("PreToolUse", { tool_name: "Read", tool_use_id: "t1" });
      h.advance(2000);
      h.poll([row({ status: "busy" })]);
      expect(h.record()).toMatchObject({
        origin: "cli",
        startedAt: T0 - 60_000,
        kind: "interactive",
      });
      h.poll([row({ status: "busy", kind: "background", id: "bg1", state: "working" })]);
      expect(h.record()).toMatchObject({ origin: "cli", backgroundId: "bg1" });
    });

    it("P4: a background row sets origin background", () => {
      h.hook("SessionStart");
      h.poll([row({ kind: "background" })]);
      expect(h.record().origin).toBe("background");
    });

    function asleep(): void {
      h.hook("SessionStart", { source: "resume" }); // FB-34: not a prompt-less ghost
      h.poll([], { startMono: h.clock.mono });
      h.poll([], { startMono: h.clock.mono });
      expect(h.record()).toMatchObject({ live: false, state: "asleep" });
    }

    it("H4: a hook for a session that is not live with a dead PID only sets lastActivityAt", () => {
      asleep();
      const before = { ...h.record() };
      h.advance(5000);
      const changes = h.hook(
        "UserPromptSubmit",
        { prompt_id: "p9", session_title: "x" },
        { pid: DEAD_PID },
      );
      expect(h.record()).toEqual({
        ...before,
        lastActivityAt: h.clock.wall - 10,
        lastHookAt: h.clock.wall - 10,
        updatedAt: h.clock.wall - 10,
      });
      expect(kinds(changes)).toEqual(["session:updated", "hookSeen"]);
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "t" }, { pid: null });
      expect(h.record()).toMatchObject({ live: false, state: "asleep" });
    });

    it("H4: an active tombstone keeps a late hook from reviving the session", () => {
      asleep();
      const entry = h.roster.entry(S1);
      if (!entry) throw new Error("no entry");
      entry.tombstone = { pid: PID, untilMono: h.clock.mono + 10_000 };
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "t" });
      expect(h.record()).toMatchObject({ live: false, state: "asleep" });
      h.advance(10_000);
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "t2" });
      expect(h.record()).toMatchObject({ live: true, state: "working" });
    });

    it("H4: SessionEnd for a session that is not live never revives it", () => {
      asleep();
      h.hook("SessionEnd", { reason: "other" });
      expect(h.record()).toMatchObject({ live: false, state: "asleep" });
    });

    it("H5: a hook with a live PID revives a session that is not live, then applies its row", () => {
      asleep();
      h.hook("UserPromptSubmit", { prompt_id: "p2" }, { pid: NEW_PID });
      expect(h.record()).toMatchObject({
        live: true,
        state: "working",
        pid: NEW_PID,
        startedAt: null,
        endReason: null,
      });
    });
  });

  describe("H6–H14 rows", () => {
    beforeEach(() => {
      h.hook("SessionStart");
    });

    it("H6: UserPromptSubmit (main) → working, clearing the wait and open tools", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "t1", prompt_id: "p1" });
      h.hook("PermissionRequest", { tool_name: "Bash", prompt_id: "p1" });
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
      h.hook("UserPromptSubmit", { prompt_id: "p2" });
      expect(h.record()).toMatchObject({ state: "working", waitingFor: null });
      expect(activity(h)).toEqual(["thinking", null]);
      expect(h.roster.entry(S1)?.waitOwner).toBeNull();
      expect(h.roster.entry(S1)?.openTools.size).toBe(0);
    });

    it("H6: a subagent's or a stopped prompt's UserPromptSubmit changes no state", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1", agent_id: "a1" });
      expect(h.record().state).toBe("idle");
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("Stop", { prompt_id: "p1" });
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      expect(h.record().state).toBe("idle");
    });

    it("H7: PreToolUse (main) opens the tool: idle → working with the tool's activity", () => {
      h.hook("PreToolUse", { tool_name: "Edit", tool_use_id: "t1", prompt_id: "p1" });
      expect(h.record().state).toBe("working");
      expect(activity(h)).toEqual(["writing", "Edit"]);
      h.hook("PreToolUse", { tool_name: "mcp__x__y", tool_use_id: "t2", prompt_id: "p1" });
      expect(activity(h)).toEqual(["running", "mcp__x__y"]);
    });

    it("H7: AskUserQuestion → waiting/question owned by main, with a poll soon (criterion 9)", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      const changes = h.hook("PreToolUse", {
        tool_name: "AskUserQuestion",
        tool_use_id: "q1",
        prompt_id: "p1",
      });
      expect(kinds(changes)).toEqual(["session:updated", "pollSoon", "hookSeen"]);
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "question" });
      expect(activity(h)).toEqual(["calling_user", "AskUserQuestion"]);
      h.hook("PostToolUse", { tool_name: "AskUserQuestion", tool_use_id: "q1", prompt_id: "p1" });
      expect(h.record()).toMatchObject({ state: "working", waitingFor: null });
    });

    it("H7: a closed tool id or a stopped prompt never reopens; waiting stays waiting", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("PostToolUse", { tool_name: "Read", tool_use_id: "t1", prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Read", tool_use_id: "t1", prompt_id: "p1" });
      expect(activity(h)).toEqual(["thinking", null]);
      h.hook("PermissionRequest", { tool_name: "Bash", prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "t2", prompt_id: "p1" });
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
      expect(activity(h)).toEqual(["calling_user", "Bash"]);
      h.hook("Stop", { prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "t3", prompt_id: "p1" });
      expect(h.record().state).toBe("idle");
      expect(h.roster.entry(S1)?.openTools.size).toBe(0);
    });

    it("H8: a subagent's PreToolUse only sets lastActivityAt", () => {
      const before = { ...h.record() };
      h.advance(1000);
      h.hook("PreToolUse", {
        tool_name: "Bash",
        tool_use_id: "s1",
        agent_id: "a1",
        agent_type: "x",
      });
      const at = h.clock.wall - 10;
      expect(h.record()).toEqual({
        ...before,
        prompted: true, // FB-34: a subagent hook proves a prompt was given
        lastActivityAt: at,
        lastHookAt: at,
        updatedAt: at,
      });
      expect(h.roster.entry(S1)?.openTools.size).toBe(0);
    });

    it("H16: SubagentStart changes nothing of the main session but its activity stamps", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      const before = { ...h.record() };
      h.advance(500);
      h.hook("SubagentStart", { agent_id: "a1", agent_type: "general-purpose" });
      const at = h.clock.wall - 10;
      expect(h.record()).toEqual({ ...before, lastActivityAt: at, lastHookAt: at, updatedAt: at });
      expect(h.roster.entry(S1)?.openTools.size).toBe(0);
    });

    it("H17: SubagentStop ends only a wait owned by that agent_id", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("PermissionRequest", { tool_name: "Bash", agent_id: "a1" });
      expect(h.record().state).toBe("waiting");
      h.hook("SubagentStop", { agent_id: "a2", agent_type: "x" });
      expect(h.record().state).toBe("waiting");
      h.hook("SubagentStop"); // no agent_id: never the main agent's
      expect(h.record().state).toBe("waiting");
      h.hook("SubagentStop", { agent_id: "a1", agent_type: "x" });
      expect(h.record()).toMatchObject({ state: "working", waitingFor: null });

      h.hook("PermissionRequest", { tool_name: "Bash" }); // the main agent's own wait
      h.hook("SubagentStop", { agent_id: "a1", agent_type: "x" });
      expect(h.record().state).toBe("waiting");
    });

    it("H9/H10: a subagent's PermissionRequest waits until that subagent's next PostToolUse", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Agent", tool_use_id: "m1", prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "s1", agent_id: "a1" });
      const changes = h.hook("PermissionRequest", { tool_name: "Bash", agent_id: "a1" });
      expect(kinds(changes)).toContain("pollSoon");
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
      expect(activity(h)).toEqual(["calling_user", "Agent"]);
      expect(h.roster.entry(S1)?.waitOwner).toBe("a1");
      h.hook("PostToolUse", { tool_name: "Read", tool_use_id: "other", agent_id: "a2" });
      h.hook("PostToolUse", { tool_name: "Grep", tool_use_id: "m0", prompt_id: "p1" });
      expect(h.record().state).toBe("waiting");
      h.hook("PostToolUse", { tool_name: "Bash", tool_use_id: "s1", agent_id: "a1" });
      expect(h.record()).toMatchObject({ state: "working", waitingFor: null });
      expect(activity(h)).toEqual(["running", "Agent"]);
    });

    it("H9: PostToolUseFailure and PermissionDenied close the tool and end the owner's wait", () => {
      for (const event of ["PostToolUseFailure", "PermissionDenied"] as const) {
        h.hook("UserPromptSubmit", { prompt_id: `p-${event}` });
        h.hook("PreToolUse", {
          tool_name: "Bash",
          tool_use_id: `t-${event}`,
          prompt_id: `p-${event}`,
        });
        h.hook("PermissionRequest", { tool_name: "Bash" });
        h.hook(event, { tool_name: "Bash", tool_use_id: `t-${event}` });
        expect(h.record()).toMatchObject({ state: "working", waitingFor: null });
        expect(activity(h)).toEqual(["thinking", null]);
        expect(h.roster.entry(S1)?.closedToolIds.has(`t-${event}`)).toBe(true);
      }
    });

    it("E05 S5: only a main-agent PostToolUseFailure that is not an interrupt sets toolErrorAt, once", () => {
      const sessionUpdates = (changes: Change[]) =>
        sessionChanges(changes).filter((c) => c.event === "updated").length;
      h.hook("UserPromptSubmit", { prompt_id: "pe" });
      expect(h.wire().toolErrorAt).toBeNull();
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "ok", prompt_id: "pe" });
      h.hook("PostToolUse", { tool_name: "Bash", tool_use_id: "ok", prompt_id: "pe" });
      // A subagent's failure, an interrupt, a denial: no marker.
      h.hook("PostToolUseFailure", { tool_name: "Bash", tool_use_id: "sub", agent_id: "a1" });
      h.hook(
        "PostToolUseFailure",
        { tool_name: "Bash", tool_use_id: "int", prompt_id: "pe" },
        { subagent: { isInterrupt: true } as never },
      );
      h.hook("PermissionDenied", { tool_name: "Bash", tool_use_id: "den", prompt_id: "pe" });
      expect(h.wire().toolErrorAt).toBeNull();
      // A failed tool call of the main agent: set, and one session.updated carries it.
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "bad", prompt_id: "pe" });
      const at = h.clock.wall;
      const changes = h.hook("PostToolUseFailure", {
        tool_name: "Bash",
        tool_use_id: "bad",
        prompt_id: "pe",
      });
      expect(sessionUpdates(changes)).toBe(1);
      expect(h.wire().toolErrorAt).toBe(new Date(at).toISOString());
      // A later success leaves it; a second failure moves it forward.
      h.hook("PostToolUse", { tool_name: "Bash", tool_use_id: "ok2", prompt_id: "pe" });
      expect(h.wire().toolErrorAt).toBe(new Date(at).toISOString());
      h.advance(1000);
      const later = h.clock.wall;
      const again = h.hook("PostToolUseFailure", { tool_name: "Bash", tool_use_id: "bad2" });
      expect(sessionUpdates(again)).toBe(1);
      expect(h.wire().toolErrorAt).toBe(new Date(later).toISOString());
      // Memory only: a restarted core (a fresh entry) has none.
      const fresh = setup();
      fresh.hook("UserPromptSubmit", { prompt_id: "px" });
      expect(fresh.wire().toolErrorAt).toBeNull();
    });

    it("E05 S5: a late PostToolUseFailure after the turn's Stop leaves toolErrorAt alone", () => {
      h.hook("UserPromptSubmit", { prompt_id: "pl" });
      h.hook("Stop", { prompt_id: "pl" });
      h.hook("PostToolUseFailure", { tool_name: "Bash", tool_use_id: "late", prompt_id: "pl" });
      expect(h.wire().toolErrorAt).toBeNull();
      // A new prompt's failure still counts.
      h.hook("UserPromptSubmit", { prompt_id: "pm" });
      h.hook("PostToolUseFailure", { tool_name: "Bash", tool_use_id: "now", prompt_id: "pm" });
      expect(h.wire().toolErrorAt).not.toBeNull();
    });

    it("FB-36: a failing shell command is a PostToolUseFailure (2.1.341 probe); a Bash PostToolUse never flinches", () => {
      // spikes/fb36-probe: `ls /no-such-dir`, `false`, `exit 130` arrive as PostToolUseFailure
      // (`error`, `is_interrupt: false`); only commands with a benign non-zero exit (grep, diff,
      // test: `returnCodeInterpretation`) and background launches arrive as PostToolUse.
      h.hook("UserPromptSubmit", { prompt_id: "pb" });
      h.hook("PostToolUse", { tool_name: "Bash", tool_use_id: "benign", prompt_id: "pb" });
      expect(h.wire().toolErrorAt).toBeNull();
      h.hook("PostToolUse", {
        tool_name: "Bash",
        tool_use_id: "sub-benign",
        agent_id: "a1",
        prompt_id: "pb",
      });
      expect(h.wire().toolErrorAt).toBeNull();
      h.hook("PostToolUseFailure", { tool_name: "Bash", tool_use_id: "ls", prompt_id: "pb" });
      expect(h.wire().toolErrorAt).not.toBeNull();
    });

    it("H10: PermissionRequest from idle waits too, and asks for a poll", () => {
      const changes = h.hook("PermissionRequest", { tool_name: "Bash" });
      expect(kinds(changes)).toEqual(["session:updated", "pollSoon", "hookSeen"]);
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
      expect(activity(h)).toEqual(["calling_user", null]);
    });

    it("H10: a PermissionRequest for AskUserQuestion stays a question, also after the poll", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "q", prompt_id: "p1" });
      h.hook("PermissionRequest", { tool_name: "AskUserQuestion", prompt_id: "p1" });
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "question" });
      h.poll([row({ status: "waiting", waitingFor: "input needed" })]);
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "question" });
    });

    it("P5': an open question keeps `question` against the poll's `input needed`", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "q", prompt_id: "p1" });
      h.hook("PermissionRequest", { tool_name: "AskUserQuestion", prompt_id: "p1" });
      h.question.open = true;
      h.advance(2000);
      h.poll([row({ status: "waiting", waitingFor: "input needed" })]);
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "question" });
    });

    it("P5': a row that held another waiting label is set to `question` while one is open", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("PermissionRequest", { tool_name: "Bash", prompt_id: "p1" });
      expect(h.record()).toMatchObject({ waitingFor: "permission_prompt" });
      h.question.open = true;
      h.advance(2000);
      h.poll([row({ status: "waiting", waitingFor: "input needed" })]);
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "question" });
    });

    it("P5': a poll moving the session into waiting/input needed gets `question`", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("Stop", { prompt_id: "p1" });
      h.question.open = true;
      h.advance(2000);
      h.poll([row({ status: "waiting", waitingFor: "input needed" })]);
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "question" });
    });

    it("FB-27: after a Stop hook the poll's stale `input needed` stays idle", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("Stop", { prompt_id: "p1" });
      h.advance(2000);
      h.poll([row({ status: "waiting", waitingFor: "input needed" })]);
      expect(h.record()).toMatchObject({ state: "idle", waitingFor: null });
    });

    it("FB-27: a genuine AskUserQuestion after a new prompt re-arms the question", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("Stop", { prompt_id: "p1" });
      h.hook("UserPromptSubmit", { prompt_id: "p2" });
      h.hook("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "q", prompt_id: "p2" });
      h.advance(2000);
      h.poll([row({ status: "waiting", waitingFor: "input needed" })]);
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "question" });
    });

    it("FB-27: a session without hooks keeps the poll's `input needed`", () => {
      h.poll([row({ status: "idle" })]);
      h.advance(2000);
      h.poll([row({ status: "waiting", waitingFor: "input needed" })]);
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "input_needed" });
    });

    it("H11: Notification permission_prompt waits unless already waiting", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      const changes = h.hook("Notification", { notification_type: "permission_prompt" });
      expect(kinds(changes)).toEqual(["session:updated", "pollSoon", "hookSeen"]);
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
      h.hook("UserPromptSubmit", { prompt_id: "p2" });
      h.hook("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "q", prompt_id: "p2" });
      h.hook("Notification", { notification_type: "permission_prompt" });
      expect(h.record()).toMatchObject({ state: "waiting", waitingFor: "question" });
    });

    it("H12: Notification idle_prompt makes idle or working idle, never a waiting session", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "t1", prompt_id: "p1" });
      h.hook("Notification", { notification_type: "idle_prompt" });
      expect(h.record().state).toBe("idle");
      expect(activity(h)).toEqual(["idle", null]);
      h.hook("PermissionRequest", {});
      h.hook("Notification", { notification_type: "idle_prompt" });
      expect(h.record().state).toBe("waiting");
    });

    it("H13: any Notification asks for a poll", () => {
      const changes = h.hook("Notification", { notification_type: "auth_success" });
      expect(kinds(changes)).toEqual(["session:updated", "pollSoon", "hookSeen"]);
      expect(h.record().state).toBe("idle");
    });

    it("H14: Stop/StopFailure (main) → idle, remembering the prompt and clearing the wait", () => {
      for (const event of ["Stop", "StopFailure"] as const) {
        h.hook("UserPromptSubmit", { prompt_id: `p-${event}` });
        h.hook("PreToolUse", {
          tool_name: "Bash",
          tool_use_id: `t-${event}`,
          prompt_id: `p-${event}`,
        });
        h.hook("PermissionRequest", {});
        h.hook(event, { prompt_id: `p-${event}` });
        expect(h.record()).toMatchObject({ state: "idle", waitingFor: null });
        expect(h.roster.entry(S1)?.lastStoppedPromptId).toBe(`p-${event}`);
        expect(h.roster.entry(S1)?.openTools.size).toBe(0);
        expect(h.roster.entry(S1)?.waitOwner).toBeNull();
      }
      h.hook("UserPromptSubmit", { prompt_id: "p3" });
      h.hook("Stop", { prompt_id: "p3", agent_id: "a1" });
      expect(h.record().state).toBe("working");
    });

    it("A1: StopFailure (main) also sets alert turn_error with alertAt; session.updated, no attention", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      const at = h.clock.wall;
      const changes = h.hook("StopFailure", { prompt_id: "p1" });
      expect(h.record()).toMatchObject({ state: "idle", alert: "turn_error", alertAt: at });
      expect(kinds(changes)).toEqual(["session:updated", "hookSeen"]);
      const [change] = sessionChanges(changes);
      expect(change?.session).toMatchObject({
        alert: "turn_error",
        alertAt: new Date(at).toISOString(),
        attentionCount: 0,
        artifactCount: 0,
      });
      expect(Session.parse(change?.session).alert).toBe("turn_error");
    });

    it("A1: a plain Stop or a subagent's StopFailure sets no alert", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("StopFailure", { prompt_id: "p1", agent_id: "a1" });
      expect(h.record()).toMatchObject({ alert: null, alertAt: null });
      h.hook("Stop", { prompt_id: "p1" });
      expect(h.record()).toMatchObject({ alert: null, alertAt: null });
    });

    it("A1: not for a session that is not live (H4) nor for an unknown one without a live PID", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("SessionEnd", { reason: "other" });
      expect(h.record()).toMatchObject({ live: false });
      h.hook("StopFailure", { prompt_id: "p1" });
      expect(h.record()).toMatchObject({ alert: null, alertAt: null });

      const other = "33333333-3333-4333-8333-333333333333";
      const changes = h.hook("StopFailure", { session_id: other }, { pid: DEAD_PID });
      expect(h.roster.entry(other)).toBeUndefined();
      expect(sessionChanges(changes)).toEqual([]);
    });

    it("A3: the next UserPromptSubmit (main) clears the alert; a subagent's does not", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("StopFailure", { prompt_id: "p1" });
      h.hook("UserPromptSubmit", { prompt_id: "p2", agent_id: "a1" });
      expect(h.record().alert).toBe("turn_error");
      const changes = h.hook("UserPromptSubmit", { prompt_id: "p2" });
      expect(h.record()).toMatchObject({ state: "working", alert: null, alertAt: null });
      expect(sessionChanges(changes)[0]?.session).toMatchObject({ alert: null, alertAt: null });
    });

    it("SessionEnd never sets the title (its H15 effects are in roster-end.test.ts)", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1", session_title: "Refactor" });
      h.advance(500);
      h.hook("SessionEnd", { reason: "prompt_input_exit", session_title: "Not a title" });
      expect(h.record().title).toBeNull();
      expect(h.wire().title).toBe("Refactor");
      expect(h.record()).toMatchObject({
        live: false,
        state: "ended",
        lastActivityAt: h.clock.wall - 10,
        lastHookAt: h.clock.wall - 10,
      });
    });

    it("any non-empty session_title sets the title in memory only, never in the stored record", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1", session_title: "Refactor" });
      expect(h.wire().title).toBe("Refactor");
      expect(h.record().title).toBeNull();
      h.hook("PreToolUse", { tool_name: "Read", tool_use_id: "t", session_title: "   " });
      expect(h.wire().title).toBe("Refactor");
      h.hook("Stop", { prompt_id: "p1", session_title: "x".repeat(300) });
      expect(h.wire().title).toHaveLength(200);
      expect(h.record().title).toBeNull();
    });

    it("keeps the most recently started open main tool through parallel calls", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Read", tool_use_id: "t1", prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Grep", tool_use_id: "t2", prompt_id: "p1" });
      h.hook("PreToolUse", { tool_name: "Bash", tool_use_id: "t3", prompt_id: "p1" });
      expect(activity(h)).toEqual(["running", "Bash"]);
      h.hook("PostToolUse", { tool_use_id: "t3" });
      expect(activity(h)).toEqual(["searching", "Grep"]);
      h.hook("PostToolUse", { tool_use_id: "t1" });
      expect(activity(h)).toEqual(["searching", "Grep"]);
      h.hook("PostToolUse", { tool_use_id: "t2" });
      expect(activity(h)).toEqual(["thinking", null]);
    });

    it("activity.since resets only when kind or tool changes", () => {
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      const since = h.record().activitySince;
      h.hook("Notification", { notification_type: "auth_success" });
      expect(h.record().activitySince).toBe(since);
      h.hook("PreToolUse", { tool_name: "Read", tool_use_id: "t1", prompt_id: "p1" });
      expect(h.record().activitySince).toBeGreaterThan(since);
    });

    it("forgets the oldest closed tool ids beyond the LRU bound", () => {
      for (let i = 0; i <= CLOSED_TOOL_IDS_MAX; i += 1)
        h.hook("PostToolUse", { tool_use_id: `c${i}` });
      const closed = h.roster.entry(S1)?.closedToolIds;
      expect(closed?.size).toBe(CLOSED_TOOL_IDS_MAX);
      expect(closed?.has("c0")).toBe(false);
      expect(closed?.has(`c${CLOSED_TOOL_IDS_MAX}`)).toBe(true);
    });
  });

  describe("hooks and the poll (P7, lastStateHookMono)", () => {
    it("P7: a poll that started within the grace of the last state-changing hook never moves state back", () => {
      h.hook("SessionStart");
      h.poll([row()]);
      h.advance(5000);
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      const hookMono = h.clock.mono - 10;
      h.poll([row({ status: "idle" })], { startMono: hookMono + 500 });
      expect(h.record().state).toBe("working");
      h.poll([row({ status: "idle" })], { startMono: hookMono + 1000 });
      expect(h.record().state).toBe("idle");
    });

    it("hooks that change neither state nor waitingFor do not move lastStateHookMono", () => {
      h.hook("SessionStart");
      h.hook("UserPromptSubmit", { prompt_id: "p1" });
      const entry = h.roster.entry(S1);
      const mark = entry?.lastStateHookMono;
      h.advance(3000);
      h.hook("PreToolUse", { tool_name: "Read", tool_use_id: "t1", prompt_id: "p1" });
      h.hook("PostToolUse", { tool_use_id: "t1" });
      h.hook("Notification", { notification_type: "auth_success" });
      expect(entry?.lastStateHookMono).toBe(mark);
      h.hook("PermissionRequest", {});
      expect(entry?.lastStateHookMono).toBe(h.clock.mono - 10);
    });

    it("P5: a debounced poll that agrees may refine waitingFor; leaving waiting by poll clears the owner", () => {
      h.hook("SessionStart");
      h.hook("PermissionRequest", {});
      h.poll([row({ status: "waiting", waitingFor: "permission prompt" })]);
      expect(h.record().waitingFor).toBe("permission_prompt");
      h.advance(2000);
      h.poll([row({ status: "busy" })]);
      expect(h.record().state).toBe("working");
      expect(h.roster.entry(S1)?.waitOwner).toBeNull();
    });

    it("X1 does not count a poll that started before the session's last state-changing hook", () => {
      const started = h.clock.mono;
      h.hook("SessionStart");
      h.poll([], { startMono: started - 1 });
      h.poll([], { startMono: started - 1 });
      expect(h.record().live).toBe(true);
    });
  });

  it("health.lastHookAt follows every admitted hook", () => {
    h.hook("SessionStart");
    h.advance(1000);
    h.hook("SessionEnd", { session_id: "22222222-2222-4222-8222-222222222222" });
    expect(h.roster.health.lastHookAt).toBe(new Date(h.clock.wall - 10).toISOString());
  });
});

const MAIN = "main";

// --- shuffled replays (criterion 10) -------------------------------------------------------

/** A turn shaped like the one recorded on this Mac (Claude Code 2.1.333), offsets in ms. */
function recordedTurn(): TimedHook[] {
  const p = "p1";
  return [
    [0, "SessionStart", { source: "startup" }],
    [0, "UserPromptSubmit", { prompt_id: p }],
    [1178, "PreToolUse", { prompt_id: p, tool_name: "Read", tool_use_id: "r1" }],
    [1189, "PostToolUse", { prompt_id: p, tool_name: "Read", tool_use_id: "r1" }],
    [2662, "PreToolUse", { prompt_id: p, tool_name: "Edit", tool_use_id: "e1" }],
    [2670, "PostToolUse", { prompt_id: p, tool_name: "Edit", tool_use_id: "e1" }],
    [3112, "PreToolUse", { prompt_id: p, tool_name: "Bash", tool_use_id: "b1" }],
    [3121, "PermissionRequest", { prompt_id: p, tool_name: "Bash" }],
    [9121, "Notification", { prompt_id: p, notification_type: "permission_prompt" }],
    [10603, "PostToolUse", { prompt_id: p, tool_name: "Bash", tool_use_id: "b1" }],
    [11066, "Stop", { prompt_id: p }],
  ].map(([offsetMs, event, meta]) => ({
    offsetMs: offsetMs as number,
    event: event as HookEventName,
    meta: meta as Partial<HookMeta>,
  }));
}

/** Tight hooks (all within the 500 ms window): parallel tools, a subagent wait, two prompts. */
function tightSequence(): TimedHook[] {
  const rows: Array<[number, HookEventName, Partial<HookMeta>]> = [
    [0, "SessionStart", {}],
    [5, "UserPromptSubmit", { prompt_id: "p1" }],
    [20, "PreToolUse", { prompt_id: "p1", tool_name: "Read", tool_use_id: "a" }],
    [25, "PreToolUse", { prompt_id: "p1", tool_name: "Grep", tool_use_id: "b" }],
    [30, "PostToolUse", { prompt_id: "p1", tool_use_id: "a" }],
    [40, "PostToolUse", { prompt_id: "p1", tool_use_id: "b" }],
    [60, "PreToolUse", { prompt_id: "p1", tool_name: "Agent", tool_use_id: "m" }],
    [70, "PreToolUse", { tool_name: "Bash", tool_use_id: "s", agent_id: "a1" }],
    [80, "PermissionRequest", { tool_name: "Bash", agent_id: "a1" }],
    [3080, "PostToolUse", { tool_use_id: "s", agent_id: "a1" }],
    [3100, "PostToolUse", { prompt_id: "p1", tool_use_id: "m" }],
    [3120, "Stop", { prompt_id: "p1" }],
    [3140, "Notification", { notification_type: "auth_success" }],
    [5000, "UserPromptSubmit", { prompt_id: "p2" }],
    [5010, "PreToolUse", { prompt_id: "p2", tool_name: "AskUserQuestion", tool_use_id: "q" }],
    [9000, "PostToolUse", { prompt_id: "p2", tool_name: "AskUserQuestion", tool_use_id: "q" }],
    [9010, "PreToolUse", { prompt_id: "p2", tool_name: "Write", tool_use_id: "w" }],
    [9020, "PostToolUseFailure", { prompt_id: "p2", tool_use_id: "w" }],
    [9030, "StopFailure", { prompt_id: "p2" }],
  ];
  return rows.map(([offsetMs, event, meta]) => ({ offsetMs, event, meta }));
}

function freshRoster(): Roster {
  return claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    isAlive: () => true,
    hookGraceMs: 1000,
    rosterWindowMs: 48 * HOUR,
    membership: new Membership({ realpath: (path) => path }),
  });
}

describe("shuffled replays (criterion 10)", () => {
  const sequences: Array<[string, TimedHook[], ReturnType<typeof endState>]> = [
    [
      "recorded turn",
      recordedTurn(),
      { state: "idle", waitingFor: null, live: true, kind: "idle", tool: null },
    ],
    [
      "tight sequence",
      tightSequence(),
      { state: "idle", waitingFor: null, live: true, kind: "idle", tool: null },
    ],
  ];

  for (const [name, sequence, expected] of sequences) {
    it(`${name}: 300 shuffles within 500 ms end where the in-order replay ends`, () => {
      const inOrder = endState(replayInOrder(freshRoster(), S1, "/w/a", sequence), S1);
      expect(inOrder).toEqual(expected);
      for (let seed = 1; seed <= 300; seed += 1) {
        const roster = replayShuffled(freshRoster(), S1, "/w/a", sequence, mulberry32(seed));
        expect(endState(roster, S1), `seed ${seed}`).toEqual(inOrder);
      }
    });
  }

  it("a late Stop, PreToolUse or UserPromptSubmit of a finished turn changes nothing", () => {
    const roster = replayInOrder(freshRoster(), S1, "/w/a", recordedTurn());
    const entry = roster.entry(S1);
    const before = { ...entry?.record };
    replayInOrder(roster, S1, "/w/a", [
      { offsetMs: 11_200, event: "Stop", meta: { prompt_id: "p1" } },
      {
        offsetMs: 11_300,
        event: "PreToolUse",
        meta: { prompt_id: "p1", tool_name: "Bash", tool_use_id: "late" },
      },
      { offsetMs: 11_400, event: "UserPromptSubmit", meta: { prompt_id: "p1" } },
      {
        offsetMs: 11_500,
        event: "PreToolUse",
        meta: { prompt_id: "p2", tool_name: "Bash", tool_use_id: "b1" },
      },
    ]);
    const { lastActivityAt, lastHookAt, updatedAt, ...rest } = entry?.record ?? before;
    const { lastActivityAt: _a, lastHookAt: _h, updatedAt: _u, ...restBefore } = before;
    expect(rest).toEqual(restBefore);
    expect(lastActivityAt).toBeGreaterThan(_a ?? 0);
    expect([lastHookAt, updatedAt].every((value) => typeof value === "number")).toBe(true);
    expect(entry?.openTools.size).toBe(0);
  });
});

// --- recorded fixtures (criteria 10, 13) ----------------------------------------------------

interface HookFixture {
  claudeVersion: string;
  askUserQuestionPollWaitingFor: string | null;
  notObserved: string[];
  sequences: Array<{
    sessionId: string;
    cwd: string;
    hooks: Array<{ offsetMs: number; payload: Record<string, unknown> }>;
  }>;
}

const FIXTURE = JSON.parse(
  readFileSync(new URL("../../core/fixtures/claude-2.1.333/hooks.json", import.meta.url), "utf8"),
) as HookFixture;
const EVENTS = JSON.parse(
  readFileSync(new URL("../../hook-shim/events.json", import.meta.url), "utf8"),
) as { events: Array<{ event: string; requiredFields: string[] }> };
const SANDBOX = "/sandbox-root";

function timedHooks(sequence: HookFixture["sequences"][number]): TimedHook[] {
  return sequence.hooks.map(({ offsetMs, payload }) => {
    const meta = parseHookMeta(payload);
    if (!meta) throw new Error("fixture payload without session_id");
    const { hook_event_name, session_id: _s, cwd: _c, ...rest } = meta;
    return { offsetMs, event: hook_event_name as HookEventName, meta: rest };
  });
}

function fixtureRoster(): Roster {
  return claudeRoster({
    roots: () => [{ projectId: "prj_R", rootPath: `${SANDBOX}/e2e/record` }],
    isAlive: () => true,
    hookGraceMs: 1000,
    rosterWindowMs: 48 * HOUR,
    membership: new Membership({ realpath: (path) => path }),
  });
}

describe("recorded hook fixtures (claude-2.1.333)", () => {
  it("hold only $SANDBOX paths and redacted content", () => {
    const whitelist = new Set<string>(HOOK_META_FIELDS);
    expect(FIXTURE.sequences.length).toBeGreaterThan(0);
    for (const sequence of FIXTURE.sequences) {
      expect(sequence.cwd.startsWith("$SANDBOX/e2e/")).toBe(true);
      for (const { payload } of sequence.hooks) {
        expect(String(payload.cwd).startsWith("$SANDBOX/e2e/")).toBe(true);
        for (const [key, value] of Object.entries(payload)) {
          if (!whitelist.has(key)) expect(value, key).toBe(REDACTED);
        }
      }
    }
    const text = JSON.stringify(FIXTURE);
    expect(text).not.toMatch(/\/Users\/|\/private\/|\/var\/folders/);
  });

  it("carry every events.json requiredField of each recorded event", () => {
    const required = new Map(EVENTS.events.map((e) => [e.event, e.requiredFields]));
    for (const sequence of FIXTURE.sequences) {
      for (const { payload } of sequence.hooks) {
        const event = String(payload.hook_event_name);
        for (const field of required.get(event) ?? []) {
          expect(Object.keys(payload), `${event}.${field}`).toContain(field);
        }
      }
    }
  });

  it("records the poll's waitingFor while AskUserQuestion is open (OQ-E01-3)", () => {
    expect(FIXTURE.askUserQuestionPollWaitingFor).toEqual(expect.any(String));
  });

  for (const sequence of FIXTURE.sequences) {
    it(`replays ${sequence.cwd.replace("$SANDBOX/", "")} in order and shuffled to one end state`, () => {
      const hooks = timedHooks(sequence);
      const cwd = sequence.cwd.replace("$SANDBOX", SANDBOX);
      const inOrder = endState(
        replayInOrder(fixtureRoster(), sequence.sessionId, cwd, hooks),
        sequence.sessionId,
      );
      // Each recording ends with the harness closing stdin: `SessionEnd(other)` (H15, OQ-E01-2).
      const parked = hooks.at(-1)?.event === "SessionEnd";
      expect(inOrder).toEqual(
        parked
          ? { state: "asleep", waitingFor: null, live: false, kind: "sleeping", tool: null }
          : { state: "idle", waitingFor: null, live: true, kind: "idle", tool: null },
      );
      for (let seed = 1; seed <= 300; seed += 1) {
        const roster = replayShuffled(
          fixtureRoster(),
          sequence.sessionId,
          cwd,
          hooks,
          mulberry32(seed),
        );
        expect(endState(roster, sequence.sessionId), `seed ${seed}`).toEqual(inOrder);
      }
    });
  }
});
