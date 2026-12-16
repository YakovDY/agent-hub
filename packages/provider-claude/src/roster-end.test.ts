/**
 * Row H15 (`SessionEnd`) and its tombstone (story 1.7, criteria 6, 7, 9): asleep or ended by
 * `reason`, open tools and the wait cleared, holder none; for `endTombstoneMs` (monotonic) late
 * hooks of the old process (H4) and poll rows with its PID (P2) never revive the session; a
 * parked session resumed under a new PID stays one entry.
 */
import { readFileSync } from "node:fs";
import type { EndReason } from "@agent-hub/contract";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { beforeEach, describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { AgentRow } from "./agents-poller/row.ts";
import type { HookEventName, HookMeta } from "./hook-ingress/meta.ts";
import { type Change, END_TOMBSTONE_MS, endReasonOf } from "./sessions.ts";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const PID = 4242;
const NEW_PID = 5151;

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
  const advance = (ms: number, wallMs = ms) => {
    clock.wall += wallMs;
    clock.mono += ms;
  };
  const stamp = () => ({ wall: clock.wall, mono: clock.mono });
  const hook = (
    event: HookEventName,
    meta: Partial<HookMeta> = {},
    pid: number | null = PID,
  ): Change[] => {
    const full: HookMeta = { hook_event_name: event, session_id: S1, cwd: "/w/a", ...meta };
    const changes = roster.apply({
      kind: "hook",
      event,
      meta: full,
      fields: Object.keys(full),
      pid,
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
  const entry = () => {
    const found = roster.entry(S1);
    if (!found) throw new Error("no session");
    return found;
  };
  return { roster, dead, clock, advance, hook, poll, entry };
}

function row(extra: Partial<AgentRow> = {}): AgentRow {
  return {
    cwd: "/w/a",
    kind: "interactive",
    startedAt: T0 - 60_000,
    pid: PID,
    sessionId: S1,
    status: "busy",
    ...extra,
  } as AgentRow;
}

describe("H15: SessionEnd on a live session", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
  });

  /** A live session working on an open Bash tool and waiting on a permission prompt. */
  function busySession() {
    h.hook("SessionStart");
    h.roster.apply({
      kind: "registry",
      entries: [{ pid: PID, sessionId: S1, ownerPid: 1 }],
      swttch: "ok",
      at: { wall: h.clock.wall, mono: h.clock.mono },
    });
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("PreToolUse", { prompt_id: "p1", tool_name: "Bash", tool_use_id: "t1" });
    h.hook("PermissionRequest", { prompt_id: "p1", tool_name: "Bash" });
    expect(h.entry().record).toMatchObject({
      live: true,
      state: "waiting",
      waitingFor: "permission_prompt",
      holder: "plugin",
      origin: "plugin",
      currentTool: "Bash",
    });
  }

  const cases: Array<[string | undefined, "ended" | "asleep", EndReason]> = [
    ["clear", "ended", "clear"],
    ["logout", "ended", "logout"],
    ["prompt_input_exit", "ended", "prompt_input_exit"],
    ["other", "asleep", "other"],
    ["resume", "asleep", "resume"],
    [undefined, "asleep", "other"],
    ["bypass_permissions_disabled", "asleep", "other"],
  ];

  for (const [reason, state, endReason] of cases) {
    it(`reason ${reason ?? "(missing)"} → ${state}, endReason ${endReason}`, () => {
      busySession();
      const at = { ...h.clock };
      const changes = h.hook("SessionEnd", reason === undefined ? {} : { reason });
      const { record, openTools, waitOwner, tombstone, missCount } = h.entry();
      expect(record).toMatchObject({
        live: false,
        state,
        endReason,
        waitingFor: null,
        holder: "none",
        origin: "plugin",
        pid: PID,
        activityKind: state === "asleep" ? "sleeping" : "idle",
        currentTool: null,
        stateSince: at.wall,
        lastActivityAt: at.wall,
      });
      expect(openTools.size).toBe(0);
      expect(waitOwner).toBeNull();
      expect(missCount).toBe(0);
      expect(tombstone).toEqual({ pid: PID, untilMono: at.mono + END_TOMBSTONE_MS });
      expect(changes.map((c) => (c.kind === "session" ? `session:${c.event}` : c.kind))).toEqual([
        "session:updated",
        "hookSeen",
      ]);
    });
  }

  it("endReasonOf keeps EndReason values and maps the rest to other", () => {
    for (const value of ["clear", "resume", "logout", "prompt_input_exit", "other"]) {
      expect(endReasonOf(value)).toBe(value);
    }
    expect(endReasonOf(undefined)).toBe("other");
    expect(endReasonOf("")).toBe("other");
    expect(endReasonOf("CLEAR")).toBe("other");
  });

  it("tombstones the header PID when the session's PID was never known", () => {
    h.hook("SessionStart", {}, null);
    expect(h.entry().record.pid).toBeNull();
    const at = h.clock.mono;
    h.hook("SessionEnd", { reason: "other" }, NEW_PID);
    expect(h.entry().tombstone).toEqual({ pid: NEW_PID, untilMono: at + END_TOMBSTONE_MS });
  });

  it("a null tombstone PID still guards H4, and P2 never matches it", () => {
    h.hook("SessionStart", {}, null);
    h.hook("SessionEnd", { reason: "other" }, null);
    expect(h.entry().tombstone?.pid).toBeNull();
    h.hook("Stop", { prompt_id: "late" }, PID);
    expect(h.entry().record).toMatchObject({ live: false, state: "asleep" });
    // A row without a PID is not a tombstoned PID: P3 revives.
    h.poll([row({ pid: undefined })]);
    expect(h.entry().record).toMatchObject({ live: true, state: "working", endReason: null });
  });

  it("uses endTombstoneMs from the options", () => {
    const roster = claudeRoster({
      roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
      isAlive: () => true,
      hookGraceMs: 1000,
      rosterWindowMs: 48 * HOUR,
      endTombstoneMs: 2500,
      membership: new Membership({ realpath: (path) => path }),
    });
    for (const event of ["SessionStart", "SessionEnd"] as const) {
      roster.apply({
        kind: "hook",
        event,
        meta: { hook_event_name: event, session_id: S1, cwd: "/w/a" },
        fields: [],
        pid: PID,
        at: { wall: T0, mono: 100 },
      });
    }
    expect(roster.entry(S1)?.tombstone).toEqual({ pid: PID, untilMono: 2600 });
  });

  it("SessionEnd for an unknown session creates nothing", () => {
    const changes = h.hook("SessionEnd", { session_id: S2, reason: "clear" });
    expect(h.roster.entry(S2)).toBeUndefined();
    expect(h.roster.size).toBe(0);
    expect(changes.map((c) => c.kind)).toEqual(["hookSeen"]);
  });

  it("a second SessionEnd on the ended session changes only activity (H4)", () => {
    busySession();
    h.hook("SessionEnd", { reason: "other" });
    const before = { ...h.entry().record };
    h.hook("SessionEnd", { reason: "clear" });
    expect(h.entry().record).toMatchObject({
      state: before.state,
      endReason: "other",
      live: false,
    });
  });
});

describe("tombstone: H4 and P2 for endTombstoneMs (monotonic)", () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
    h.hook("SessionStart");
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("SessionEnd", { reason: "other" });
  });

  it("H4: a late hook within 10 s only marks activity, even after a big wall jump", () => {
    // Wall time jumps an hour (a wake), monotonic time barely moves: still tombstoned.
    h.advance(5000, HOUR);
    const before = { ...h.entry().record };
    const at = h.clock.wall;
    h.hook("PreToolUse", { prompt_id: "p1", tool_name: "Bash", tool_use_id: "late" });
    expect(h.entry().record).toEqual({
      ...before,
      lastActivityAt: at,
      lastHookAt: at,
      updatedAt: at,
    });
    expect(h.entry().openTools.size).toBe(0);
  });

  it("H5: after 10 s a hook from a live PID revives it", () => {
    h.advance(END_TOMBSTONE_MS);
    h.hook("UserPromptSubmit", { prompt_id: "p2" });
    expect(h.entry().record).toMatchObject({ live: true, state: "working", endReason: null });
    expect(h.entry().tombstone).toBeNull();
  });

  it("P2: a row with the old PID within 10 s is ignored", () => {
    h.advance(9000);
    const before = { ...h.entry().record };
    expect(h.poll([row()]).filter((c) => c.kind === "session")).toEqual([]);
    expect(h.entry().record).toEqual(before);
  });

  it("P3: a row with the old PID after 10 s revives it", () => {
    h.advance(END_TOMBSTONE_MS);
    h.poll([row()]);
    expect(h.entry().record).toMatchObject({
      live: true,
      state: "working",
      pid: PID,
      endReason: null,
    });
    expect(h.entry().tombstone).toBeNull();
  });

  it("P3: a row with a new PID revives it at once", () => {
    h.advance(100);
    h.poll([row({ pid: NEW_PID, status: "idle" })]);
    expect(h.entry().record).toMatchObject({
      live: true,
      state: "idle",
      pid: NEW_PID,
      endReason: null,
    });
  });
});

describe("a parked session keeps one entry (criterion 7)", () => {
  it("SessionEnd(other) → asleep; SessionStart under a new PID → idle on the same entry", () => {
    const h = setup();
    h.hook("SessionStart");
    h.hook("UserPromptSubmit", { prompt_id: "p1" });
    h.hook("Stop", { prompt_id: "p1" });
    h.hook("SessionEnd", { reason: "other" });
    expect(h.entry().record).toMatchObject({ state: "asleep", endReason: "other", live: false });
    const firstSeenAt = h.entry().record.firstSeenAt;

    h.advance(2000);
    h.dead.add(PID);
    h.hook("SessionStart", { source: "resume" }, NEW_PID);
    expect(h.roster.size).toBe(1);
    expect(h.entry().record).toMatchObject({
      sessionId: S1,
      live: true,
      state: "idle",
      pid: NEW_PID,
      endReason: null,
      firstSeenAt,
    });
    expect(h.entry().tombstone).toBeNull();
    // A late hook of the old, now dead process changes nothing.
    h.hook("Stop", { prompt_id: "p1" }, PID);
    h.hook("UserPromptSubmit", { prompt_id: "p2" }, NEW_PID);
    expect(h.entry().record).toMatchObject({ state: "working", pid: NEW_PID });
    // A poll still listing the old PID right after the resume does not split the row.
    h.poll([row({ pid: NEW_PID }), row({ pid: PID, startedAt: T0 - 120_000 })]);
    expect(h.roster.size).toBe(1);
    expect(h.entry().record.pid).toBe(NEW_PID);
  });

  it("the recorded harness park ends with SessionEnd reason other (OQ-E01-2)", () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL("../../core/fixtures/claude-2.1.333/hooks.json", import.meta.url),
        "utf8",
      ),
    ) as { sequences: Array<{ hooks: Array<{ payload: Record<string, unknown> }> }> };
    const ends = fixture.sequences.flatMap((s) =>
      s.hooks.filter((x) => x.payload.hook_event_name === "SessionEnd").map((x) => x.payload),
    );
    expect(ends.length).toBeGreaterThan(0);
    for (const end of ends) expect(end.reason).toBe("other");
  });
});
