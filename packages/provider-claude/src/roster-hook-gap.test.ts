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
  /** Polls every 15 s for `ms`, each with `status`. */
  const pollFor = (status: string, ms: number, sessionId = S1) => {
    for (let t = 0; t < ms; t += 15_000) {
      poll(status, sessionId);
      advance(15_000);
    }
  };
  const host = () => {
    const frame = {
      t: "ready",
      v: 1,
      hostVersion: "0.1.0",
      sessionId: S1,
      pid: 900,
      claudePid: PID,
      projectRoot: "/w/a",
      cwd: "/w/a",
      origin: "launch",
      startedAt: new Date(T0).toISOString(),
      state: "starting",
      waitingFor: null,
      permissionMode: null,
      model: null,
      pending: [],
      lastTurn: null,
    };
    roster.apply({ kind: "host", sessionId: S1, frame: frame as never, at: stamp() });
  };
  return { roster, notices, hook, poll, pollFor, host, advance, hookGap };
}

describe("the no-hooks rule on the roster", () => {
  it("raises for a hook-less turn busy for 61 s or more, even if it ends before the wait does", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.pollFor("busy", 75_000);
    h.pollFor("idle", 8 * MIN);
    expect(h.notices).toEqual([]);
    h.pollFor("idle", 2 * MIN);
    expect(h.notices).toEqual([true]);
    h.hook("PreToolUse", S1, { tool_name: "Read", tool_use_id: "t" });
    expect(h.notices).toEqual([true, false]);
  });

  it("does not raise for a session idle for hours", () => {
    const h = setup();
    h.pollFor("idle", 5 * 60 * MIN);
    expect(h.notices).toEqual([]);
  });

  it("does not raise for a menu left open (/model, /help: waiting 'dialog open', no hook)", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.pollFor("waiting", 3 * 60 * MIN);
    h.pollFor("idle", 20 * MIN);
    expect(h.notices).toEqual([]);
  });

  it("does not raise for /context (busy for about 2 polls, no hook)", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.poll("busy");
    h.advance(1000);
    h.poll("busy");
    h.advance(1000);
    h.pollFor("idle", 30 * MIN);
    expect(h.notices).toEqual([]);
  });

  it("does not raise for a shell-mode command (busy, then only a Stop hook)", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.pollFor("busy", 8_000);
    h.hook("Stop");
    h.pollFor("idle", 30 * MIN);
    expect(h.notices).toEqual([]);
  });

  it("does not raise for a 30-minute tool inside a turn that sent its hook", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.hook("UserPromptSubmit");
    h.pollFor("busy", 30 * MIN);
    expect(h.notices).toEqual([]);
  });

  it("does not raise when the core started mid-turn (first seen busy)", () => {
    const h = setup();
    h.pollFor("busy", 20 * MIN);
    expect(h.notices).toEqual([]);
  });

  it("does not raise for a hook-created session whose first poll row is busy", () => {
    const h = setup();
    h.hook("SessionStart", S1, { source: "startup" });
    h.advance(MIN);
    h.pollFor("busy", 20 * MIN);
    expect(h.notices).toEqual([]);
  });

  it("does not raise for a session that ended during the wait", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.pollFor("busy", 75_000);
    h.hook("SessionEnd", S1, { reason: "other" });
    h.advance(30 * MIN);
    h.poll("idle", S2);
    expect(h.notices).toEqual([]);
  });

  it("does not raise after a wake restarted the window", () => {
    const h = setup();
    h.poll("idle");
    h.advance(MIN);
    h.pollFor("busy", 75_000);
    h.hookGap.reset();
    h.advance(8 * 60 * MIN);
    h.pollFor("busy", 20 * MIN);
    expect(h.notices).toEqual([]);
  });

  it("keeps out a session inside an ignored folder (its hooks are dropped on purpose)", () => {
    const h = setup("/w/a/sandbox/x");
    h.poll("idle");
    h.advance(MIN);
    h.pollFor("busy", 30 * MIN);
    expect(h.notices).toEqual([]);
  });

  it("keeps out a hub-hosted session", () => {
    const h = setup();
    h.host();
    h.poll("idle");
    h.advance(MIN);
    h.pollFor("busy", 30 * MIN);
    expect(h.notices).toEqual([]);
  });
});
