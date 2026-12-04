/**
 * Signals into the roster reducer (AD-25). Adapters never write state themselves: they turn
 * what they observe into one of these and hand it to `Roster.apply`. Story 1.8 adds
 * `registry`, story 1.7 `reconcile`; story 1.9 added `sweep` and `historyHealth`.
 */
import type { Health } from "@agent-hub/contract";
import type { ExitingFrame, ReadyFrame, StateFrame, TurnFrame } from "@agent-hub/contract/host";
import type { ParsedReport } from "@agent-hub/contract/provider";
import type { AgentRow } from "../adapters/agents-poller/row.ts";
import type {
  HookEventName,
  HookMeta,
  ShareFields,
  SubagentFields,
} from "../adapters/hook-ingress/meta.ts";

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
  /** Start of the poll before this one (freshness and poll-detected waits count from it). */
  previousStartedAt: Stamp | null;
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
  previousStartedAt: Stamp | null;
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
  /**
   * The share fields of a `PostToolUse` of `mcp__agent-hub__share_artifact` (AD-45); absent for
   * every other hook.
   */
  share?: ShareFields;
  /** The E04 extractors' results (AD-70): `run_in_background`, `background_tasks`, `is_interrupt`. */
  subagent?: SubagentFields;
  /**
   * Hex SHA-256 of the UTF-8 `prompt` of a `UserPromptSubmit` (AD-46); the text itself never
   * leaves the ingress. Absent for every other hook or a non-string prompt.
   */
  promptSha256?: string;
  /**
   * Hex SHA-256 of the canonical JSON of `tool_input` for `PreToolUse` and `PermissionRequest`
   * (AD-50 matching); the input itself never leaves the ingress handler.
   */
  toolInputSha256?: string;
}

/**
 * One admitted Swttch registry entry: its CLI and owner PIDs were alive at the scan. No
 * `workingDir` and no control token: those stay in the adapter (AD-4, AD-18).
 */
export interface RegistryEntry {
  pid: number;
  sessionId: string;
  ownerPid: number;
}

/**
 * The control route of one admitted entry (E02 story 5): `ok` when its backend's last
 * `capabilities` answered (then `actions` holds the listed names), `pending` while the first
 * call runs, `failing` when the last call failed, `missing` for an entry without `control`.
 * Names only: no port and no token (AD-18).
 */
export interface RegistryRoute {
  pid: number;
  sessionId: string;
  state: "ok" | "pending" | "failing" | "missing";
  /** The backend's listed actions when `state` is `ok`, else empty. */
  actions: string[];
  /** The Swttch version its `owner.argv1` path names (`answer_tool` pin), else null. */
  version: string | null;
}

/**
 * The full registry state after one scan (or after a `capabilities` result changed health or a
 * route): every admitted entry, and `health.swttch`. Entries outside every registered root
 * never get here.
 */
export interface RegistrySignal {
  kind: "registry";
  entries: RegistryEntry[];
  /** One per admitted entry; absent means every entry's route is `missing` (E02 story 5). */
  routes?: RegistryRoute[];
  swttch: Health["swttch"];
  at: Stamp;
  /** The first file event this scan answers (freshness counts from it); absent otherwise. */
  eventAt?: Stamp;
}

/**
 * The roster sweep (AD-26; every 5 min since FB-13): sessions that left the roster window since the previous
 * sweep get `session.removed {aged_out}`, and memory drops not-live sessions older than
 * `historyDays` (retention's rule for stored rows).
 */
export interface SweepSignal {
  kind: "sweep";
  at: Stamp;
}

/** The outcome of one history read; `health.history` follows it. */
export interface HistoryHealthSignal {
  kind: "historyHealth";
  ok: boolean;
  at: Stamp;
}

/**
 * A session host's link went down (E02 AD-43): `hostAlive` from `kill(hostPid, 0)` at close.
 * A dead host is HL4; a live one only makes the session `host_unreachable` until 2.3 reconnects.
 */
export interface LinkLostFrame {
  t: "link_lost";
  hostAlive: boolean;
}

/** The host frames that change roster state, plus the link's own loss. */
export type HostSignalFrame = ReadyFrame | StateFrame | TurnFrame | ExitingFrame | LinkLostFrame;

/** One frame from a session host's link (rows HL1–HL4, story 2.2). */
export interface HostSignal {
  kind: "host";
  sessionId: string;
  frame: HostSignalFrame;
  at: Stamp;
}

/** One valid report of a configured provider plugin; `provider` is its validated id (FB-15). */
export interface ProviderSignal {
  kind: "provider";
  provider: string;
  report: ParsedReport;
  at: Stamp;
}

/** A plugin was switched off: its live sessions go asleep (FB-15). */
export interface ProviderOffSignal {
  kind: "providerOff";
  provider: string;
  at: Stamp;
}

export type Signal =
  | ProviderSignal
  | ProviderOffSignal
  | HostSignal
  | PollSignal
  | PollFailedSignal
  | ProbeSignal
  | HookSignal
  | SweepSignal
  | HistoryHealthSignal
  | RegistrySignal;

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
