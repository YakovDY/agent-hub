/**
 * The `no-hooks` rule on the roster: which poll and hook signals feed it, and which sessions are
 * kept out (hub-hosted, inside an ignored folder, first seen busy, busy through a hook).
 */
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import { HookGapWatch } from "./hook-gap.ts";
import type { HookEventName, HookMeta } from "./hook-ingress/meta.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-19T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const PID = 4242;

function setup(cwd = "/w/a") {
  const notices: boolean[] = [];
  const hookGap = new HookGapWatch((active) => notices.push(active));
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a", ignoredFolders: ["sandbox"] }],
    isAlive: () => true,
    hookGraceMs: 1000,
    rosterWindowMs: 48 * 3_600_000,
    membership: new Membership({ realpath: (path) => path }),
    hookGap,
  });
  const clock = { wall: T0, mono: 10_000 };
  const advance = (ms: number) => {
    clock.wall += ms;
    clock.mono += ms;
  };
  const stamp = () => ({ wall: clock.wall, mono: clock.mono });
  const hook = (event: HookEventName, sessionId = S1, meta: Partial<HookMeta> = {}) => {
    const full: HookMeta = { hook_event_name: event, session_id: sessionId, cwd, ...meta };
    roster.apply({ kind: "hook", event, meta: full, fields: [], pid: PID, at: stamp() });
  };
  const poll = (status: string, sessionId = S1) => {
    const row = { cwd, kind: "interactive", startedAt: T0 - MIN, pid: PID, sessionId, status };
    roster.apply({
      kind: "poll",
      rows: [row as AgentRow],
      startedAt: stamp(),
      endedAt: stamp(),
      previousStartedAt: null,
    });
  };
  return { roster, notices, hook, poll, advance, hookGap };
}

describe("the no-hooks rule on the roster", () => {
  it("raises for a session that turned busy by the poll with no hook for 10 minutes", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.poll("busy");
    h.advance(9 * MIN);
    h.poll("busy");
    expect(h.notices).toEqual([]);
    h.advance(MIN + 1);
    h.poll("busy");
    expect(h.notices).toEqual([true]);
    h.hook("PreToolUse", S1, { tool_name: "Read", tool_use_id: "t" });
    expect(h.notices).toEqual([true, false]);
  });

  it("does not raise for a session idle for hours", () => {
    const h = setup();
    for (let i = 0; i < 300; i++) {
      h.poll("idle");
      h.advance(MIN);
    }
    expect(h.notices).toEqual([]);
  });

  it("does not raise for a 30-minute tool inside a turn that sent its hook", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.hook("UserPromptSubmit");
    for (let i = 0; i < 30; i++) {
      h.advance(MIN);
      h.poll("busy");
    }
    expect(h.notices).toEqual([]);
  });

  it("does not raise when the core started mid-turn (first seen busy)", () => {
    const h = setup();
    for (let i = 0; i < 20; i++) {
      h.poll("busy");
      h.advance(MIN);
    }
    expect(h.notices).toEqual([]);
  });

  it("does not raise for a stored session the first poll finds busy", () => {
    const h = setup();
    h.hook("SessionStart", S1, { source: "startup" });
    h.advance(MIN);
    // A hook-created session was not seen idle by the poll: first poll row is busy.
    h.poll("busy");
    h.advance(20 * MIN);
    h.poll("busy");
    expect(h.notices).toEqual([]);
  });

  it("does not raise for a session that ended during the wait", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.poll("busy");
    h.hook("SessionEnd", S1, { reason: "other" });
    h.advance(30 * MIN);
    h.poll("idle", S2);
    expect(h.notices).toEqual([]);
  });

  it("does not raise after a wake restarted the window", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.poll("busy");
    h.hookGap.reset();
    h.advance(8 * 60 * MIN);
    h.poll("busy");
    expect(h.notices).toEqual([]);
  });

  it("keeps out a session inside an ignored folder (its hooks are dropped on purpose)", () => {
    const h = setup("/w/a/sandbox/x");
    h.poll("idle");
    h.advance(MIN);
    h.poll("busy");
    h.advance(30 * MIN);
    h.poll("busy");
    expect(h.notices).toEqual([]);
  });
});
