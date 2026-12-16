/**
 * FB-26 in the reducer: a main agent's turn ending (working to idle) sets the unseen-update
 * marker; waiting, discovery and subagents do not; `markSeen` clears it, never moves back and
 * never passes the latest turn end; it stays through asleep.
 */
import { Session } from "@agent-hub/contract";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { beforeEach, describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import type { HookEventName, HookMeta } from "./hook-ingress/meta.ts";
import type { Change } from "./sessions.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const PID = 4242;

function setup() {
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    isAlive: () => true,
    hookGraceMs: 1000,
    rosterWindowMs: 48 * 3_600_000,
    membership: new Membership({ realpath: (path) => path }),
  });
  const clock = { wall: T0, mono: 10_000 };
  const tick = () => {
    clock.wall += 1000;
    clock.mono += 1000;
    return { wall: clock.wall, mono: clock.mono };
  };
  return {
    roster,
    clock,
    hook(event: HookEventName, meta: Partial<HookMeta> = {}): Change[] {
      return roster.apply({
        kind: "hook",
        event,
        meta: { hook_event_name: event, session_id: S1, cwd: "/w/a", ...meta } as HookMeta,
        fields: [],
        pid: PID,
        at: tick(),
      });
    },
    poll(status: string): Change[] {
      const startedAt = tick();
      return roster.apply({
        kind: "poll",
        rows: [
          {
            cwd: "/w/a",
            kind: "interactive",
            startedAt: T0 - 1000,
            pid: PID,
            sessionId: S1,
            status,
          },
        ] as AgentRow[],
        startedAt,
        endedAt: tick(),
      });
    },
    record() {
      const entry = roster.entry(S1);
      if (!entry) throw new Error("no session");
      return entry.record;
    },
    wire() {
      const session = roster.wireSession(S1);
      if (!session) throw new Error("no session");
      return Session.parse(session);
    },
  };
}

describe("FB-26 unseen-update marker (reducer)", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
    h.hook("SessionStart");
  });

  it("a main-agent Stop sets the marker and sends session.updated with the turn end", () => {
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    expect(h.wire().unseenTurnEndAt).toBeNull();
    const changes = h.hook("Stop", { prompt_id: "p1" });
    const end = h.clock.wall;
    expect(h.record()).toMatchObject({ state: "idle", lastTurnEndAt: end, seenTurnEndAt: null });
    expect(h.wire().unseenTurnEndAt).toBe(new Date(end).toISOString());
    const updated = changes.flatMap((c) => (c.kind === "session" ? [c] : []));
    expect(updated[0]?.event).toBe("updated");
    expect(updated[0]?.session.unseenTurnEndAt).toBe(new Date(end).toISOString());
  });

  it("a session that waits has no marker; a subagent's Stop sets none", () => {
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("PermissionRequest", { tool_name: "Bash" });
    expect(h.record().state).toBe("waiting");
    expect(h.wire().unseenTurnEndAt).toBeNull();
    h.hook("PostToolUse", { tool_name: "Bash", tool_use_id: "t1" });
    h.hook("Stop", { prompt_id: "p1", agent_id: "a1" });
    expect(h.record().lastTurnEndAt).toBeNull();
  });

  it("a session first seen idle (discovered, or from before the marker) has none", () => {
    expect(h.record()).toMatchObject({ lastTurnEndAt: null, seenTurnEndAt: null });
    h.poll("idle");
    expect(h.wire().unseenTurnEndAt).toBeNull();
  });

  it("a turn the poll sees end sets the marker too (no hooks)", () => {
    h.poll("busy");
    expect(h.record().state).toBe("working");
    h.poll("idle");
    expect(h.wire().unseenTurnEndAt).not.toBeNull();
  });

  it("markSeen clears it, is idempotent, and a later turn end sets it again", () => {
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("Stop", { prompt_id: "p1" });
    const first = h.record().lastTurnEndAt as number;
    const done = h.roster.markSeen(S1, first);
    expect(done).toMatchObject({ changed: true, previous: null });
    expect(h.wire().unseenTurnEndAt).toBeNull();
    expect(h.roster.markSeen(S1, first)).toMatchObject({ changed: false });
    h.hook("UserPromptSubmit", { prompt_id: "p2" });
    h.hook("Stop", { prompt_id: "p2" });
    expect(h.wire().unseenTurnEndAt).toBe(
      new Date(h.record().lastTurnEndAt as number).toISOString(),
    );
  });

  it("markSeen never moves back and never passes the latest turn end", () => {
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("Stop", { prompt_id: "p1" });
    const first = h.record().lastTurnEndAt as number;
    h.hook("UserPromptSubmit", { prompt_id: "p2" });
    h.hook("Stop", { prompt_id: "p2" });
    const second = h.record().lastTurnEndAt as number;
    expect(h.roster.markSeen(S1, first)).toMatchObject({ changed: true });
    expect(h.wire().unseenTurnEndAt).not.toBeNull(); // the second turn is still unseen
    expect(h.roster.markSeen(S1, first - 5000)).toMatchObject({ changed: false });
    expect(h.record().seenTurnEndAt).toBe(first);
    expect(h.roster.markSeen(S1, second + 999_999)).toMatchObject({ changed: true });
    expect(h.record().seenTurnEndAt).toBe(second);
    expect(h.wire().unseenTurnEndAt).toBeNull();
  });

  it("markSeen(null) marks the latest turn end; an unknown session is not_found", () => {
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("Stop", { prompt_id: "p1" });
    expect(h.roster.markSeen(S1, null)).toMatchObject({ changed: true });
    expect(h.wire().unseenTurnEndAt).toBeNull();
    expect(h.roster.markSeen("nope", null)).toBe("not_found");
  });

  it("the marker stays through asleep", () => {
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("Stop", { prompt_id: "p1" });
    h.hook("SessionEnd", { reason: "other" });
    expect(h.record().state).toBe("asleep");
    expect(h.wire().unseenTurnEndAt).not.toBeNull();
  });
});
