/**
 * FB-34: a hook-covered session that never got a prompt (the IDE plugin's short `claude`
 * starts) leaves the roster when its process ends; every session with a prompt, a turn, hub
 * involvement, a resume or no hook coverage stays.
 */

import { Membership } from "@agent-hub/core/internal/domain/membership";
import { describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import type { HookEventName, HookMeta } from "./hook-ingress/meta.ts";
import type { Change } from "./sessions.ts";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-10T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const PID = 4242;

function setup() {
  const dead = new Set<number>();
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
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
  const stamp = () => ({ wall: clock.wall, mono: clock.mono });
  const hook = (event: HookEventName, meta: Partial<HookMeta> = {}): Change[] => {
    const full: HookMeta = { hook_event_name: event, session_id: S1, cwd: "/w/a", ...meta };
    const changes = roster.apply({
      kind: "hook",
      event,
      meta: full,
      fields: Object.keys(full),
      pid: PID,
      at: stamp(),
    });
    advance(10);
    return changes;
  };
  const poll = (rows: AgentRow[]): Change[] => {
    const changes = roster.apply({ kind: "poll", rows, startedAt: stamp(), endedAt: stamp() });
    advance(10);
    return changes;
  };
  const record = () => {
    const found = roster.entry(S1);
    if (!found) throw new Error("no session");
    return found.record;
  };
  const inRoster = () => roster.rosterSessions(clock.wall).some((s) => s.sessionId === S1);
  const removedEvents = (changes: Change[]) =>
    changes.filter((c) => c.kind === "removed").map((c) => c.kind === "removed" && c.reason);
  return { roster, dead, advance, hook, poll, record, inRoster, removedEvents };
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

describe("FB-34: sessions that never got a prompt", () => {
  it("removes the promptless trace: SessionStart, then SessionEnd seconds later, no prompt", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    expect(h.inRoster()).toBe(true);
    h.advance(4000);
    const changes = h.hook("SessionEnd", { reason: "other" });
    expect(h.record()).toMatchObject({ live: false, state: "asleep", prompted: false });
    expect(h.record().removedAt).not.toBeNull();
    expect(h.inRoster()).toBe(false);
    expect(h.removedEvents(changes)).toEqual(["aged_out"]);
    const session = changes.find((c) => c.kind === "session");
    expect(session).toMatchObject({ event: "none" });
  });

  it("keeps a session that had one prompt and ended", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("Stop", { prompt_id: "p1" });
    const changes = h.hook("SessionEnd", { reason: "other" });
    expect(h.record()).toMatchObject({ live: false, state: "asleep", removedAt: null });
    expect(h.inRoster()).toBe(true);
    expect(h.removedEvents(changes)).toEqual([]);
  });

  it("keeps a session whose only sign of work is a tool hook", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.hook("PreToolUse", { tool_name: "Read", tool_use_id: "t1" });
    h.hook("SessionEnd", { reason: "other" });
    expect(h.inRoster()).toBe(true);
  });

  it("keeps a live session waiting for its first prompt", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.advance(600_000);
    expect(h.record()).toMatchObject({ live: true, state: "idle", removedAt: null });
    expect(h.inRoster()).toBe(true);
  });

  it("removes a ghost found gone by the poll or the probe, not only by SessionEnd", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.advance(100);
    h.dead.add(PID);
    const changes = h.poll([]);
    expect(h.record()).toMatchObject({ live: false, state: "asleep" });
    expect(h.inRoster()).toBe(false);
    expect(h.removedEvents(changes)).toEqual(["aged_out"]);
  });

  it("keeps a hub-launched session (expected host) that ends without a prompt", () => {
    const h = setup();
    h.roster.expectHost(S1, { title: null, projectId: "prj_A" });
    h.hook("SessionStart", { source: "startup" });
    h.hook("SessionEnd", { reason: "other" });
    expect(h.record().removedAt).toBeNull();
    expect(h.inRoster()).toBe(true);
  });

  it("keeps a session whose origin is hub", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.record().origin = "hub";
    h.hook("SessionEnd", { reason: "other" });
    expect(h.inRoster()).toBe(true);
  });

  it("keeps a session resumed from history while it runs and once it worked (FB-88)", () => {
    const h = setup();
    h.hook("SessionStart", { source: "resume" });
    expect(h.record().prompted).toBe(true);
    expect(h.inRoster()).toBe(true);
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("Stop", { prompt_id: "p1" });
    h.hook("SessionEnd", { reason: "other" });
    expect(h.inRoster()).toBe(true);
  });

  it("keeps a session that was resumed later by a new process with source resume", () => {
    const h = setup();
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("Stop", { prompt_id: "p1" });
    h.hook("SessionEnd", { reason: "other" });
    h.advance(20_000);
    h.hook("SessionStart", { source: "resume" });
    h.hook("SessionEnd", { reason: "other" });
    expect(h.inRoster()).toBe(true);
  });

  it("leaves poll-only sessions alone (no hook coverage)", () => {
    const h = setup();
    h.poll([row()]);
    expect(h.record()).toMatchObject({ lastHookAt: null, prompted: true });
    h.advance(100);
    h.dead.add(PID);
    const changes = h.poll([]);
    expect(h.record()).toMatchObject({ live: false, removedAt: null });
    expect(h.inRoster()).toBe(true);
    expect(h.removedEvents(changes)).toEqual([]);
  });

  it("a removed ghost that later gets a prompt under the same id comes back (R1)", () => {
    const h = setup();
    h.hook("SessionStart", { source: "startup" });
    h.hook("SessionEnd", { reason: "other" });
    expect(h.inRoster()).toBe(false);
    h.advance(20_000);
    h.hook("SessionStart", { source: "resume" });
    h.hook("UserPromptSubmit", { prompt_id: "p2" });
    expect(h.record()).toMatchObject({ removedAt: null, prompted: true });
    expect(h.inRoster()).toBe(true);
  });
});
