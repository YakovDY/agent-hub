/**
 * Signals into the roster reducer (AD-25). Adapters never write state themselves: they turn
 * what they observe into one of these and hand it to `Roster.apply`. Story 1.8 adds
 * `registry`, story 1.7 `reconcile`.
 */
import type { AgentRow } from "../adapters/agents-poller/row.ts";
import type { HookEventName, HookMeta } from "../adapters/hook-ingress/meta.ts";

/** `wall` = `Date.now()` (display, storage); `mono` = `performance.now()` (all ordering). */
export interface Stamp {
  wall: number;
  mono: number;
}

export interface Clock {
  wall(): number;
  mono(): number;
}

export const systemClock: Clock = {
  wall: () => Date.now(),
  mono: () => performance.now(),
};

export function stampOf(clock: Clock): Stamp {
  return { wall: clock.wall(), mono: clock.mono() };
}

/** A successful `claude agents --json` poll: every parsed row, not yet filtered by root. */
export interface PollSignal {
  kind: "poll";
  rows: AgentRow[];
  startedAt: Stamp;
  endedAt: Stamp;
}

export type PollFailure =
  | "timeout"
  | "exit"
  | "spawn"
  | "output_too_large"
  | "bad_json"
  | "not_array";

/** A failed or timed-out poll; it never counts towards a session's misses. */
export interface PollFailedSignal {
  kind: "pollFailed";
  startedAt: Stamp;
  endedAt: Stamp;
  reason: PollFailure;
}

/** One process-probe tick: `kill(pid, 0)` for each live session's PID. */
export interface ProbeSignal {
  kind: "probe";
  alive: Map<number, boolean>;
  at: Stamp;
}

/**
 * One hook the ingress accepted: only the `HookMeta` whitelist, the payload's top-level field
 * names (for the census) and the shim's `x-agent-hub-pid` header (null when absent or invalid).
 * `at` is the ingress receive time.
 */
export interface HookSignal {
  kind: "hook";
  event: HookEventName;
  meta: HookMeta;
  fields: string[];
  pid: number | null;
  at: Stamp;
}

export type Signal = PollSignal | PollFailedSignal | ProbeSignal | HookSignal;

/** Timer seam so schedulers run on an injected clock in tests. */
export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const systemTimers: Timers = {
  set(fn, ms) {
    const handle = setTimeout(fn, ms);
    handle.unref();
    return handle;
  },
  clear(handle) {
    clearTimeout(handle as NodeJS.Timeout);
  },
};
