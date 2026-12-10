/**
 * Hook replays for reducer tests (criterion 10, arch-epic "Out-of-order async hooks").
 *
 * Shuffle model: each hook is delivered at its recorded fire time plus a random delay in
 * [0, 500 ms); a synchronous `PermissionRequest` is delivered before any hook fired after it
 * (Claude Code waits for its response). Each hook is applied with its delivery time as the
 * receive stamp.
 */
import type { HookEventName, HookMeta } from "../../src/providers/claude/hook-ingress/meta.ts";
import type { ClaudeRoster as Roster } from "./claude-roster.ts";

export const SHUFFLE_WINDOW_MS = 500;
const BASE_WALL = Date.parse("2026-12-01T10:00:00.000Z");
const BASE_MONO = 100_000;

export interface TimedHook {
  /** Fire time relative to the sequence start. */
  offsetMs: number;
  event: HookEventName;
  /** Whitelisted fields besides `hook_event_name`, `session_id` and `cwd`. */
  meta: Partial<HookMeta>;
}

export interface EndState {
  state: string;
  waitingFor: string | null;
  live: boolean;
  kind: string;
  tool: string | null;
}

/** A small seeded PRNG in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Delivery times under the shuffle model, in delivery order. */
export function deliveryOrder(
  hooks: readonly TimedHook[],
  random: () => number,
): Array<{ hook: TimedHook; deliverMs: number }> {
  let floor = Number.NEGATIVE_INFINITY;
  const delivered = hooks.map((hook, index) => {
    let deliverMs = hook.offsetMs + random() * SHUFFLE_WINDOW_MS;
    // Fired after a synchronous PermissionRequest: delivered after it.
    if (deliverMs <= floor) deliverMs = floor + 0.001;
    if (hook.event === "PermissionRequest") floor = deliverMs;
    return { hook, deliverMs, index };
  });
  return delivered
    .sort((a, b) => a.deliverMs - b.deliverMs || a.index - b.index)
    .map(({ hook, deliverMs }) => ({ hook, deliverMs }));
}

function apply(roster: Roster, sessionId: string, cwd: string, hook: TimedHook, atMs: number) {
  const meta: HookMeta = {
    ...hook.meta,
    hook_event_name: hook.event,
    session_id: sessionId,
    cwd,
  };
  roster.apply({
    kind: "hook",
    event: hook.event,
    meta,
    fields: Object.keys(meta),
    pid: 4242,
    at: { wall: BASE_WALL + atMs, mono: BASE_MONO + atMs },
  });
}

export function replayInOrder(
  roster: Roster,
  sessionId: string,
  cwd: string,
  hooks: readonly TimedHook[],
): Roster {
  for (const hook of hooks) apply(roster, sessionId, cwd, hook, hook.offsetMs);
  return roster;
}

export function replayShuffled(
  roster: Roster,
  sessionId: string,
  cwd: string,
  hooks: readonly TimedHook[],
  random: () => number,
): Roster {
  for (const { hook, deliverMs } of deliveryOrder(hooks, random)) {
    apply(roster, sessionId, cwd, hook, deliverMs);
  }
  return roster;
}

export function endState(roster: Roster, sessionId: string): EndState {
  const record = roster.entry(sessionId)?.record;
  if (!record) throw new Error(`no session ${sessionId}`);
  return {
    state: record.state,
    waitingFor: record.waitingFor,
    live: record.live,
    kind: record.activityKind,
    tool: record.currentTool,
  };
}
