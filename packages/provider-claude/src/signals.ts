/**
 * Signals into the roster reducer (AD-25). Adapters never write state themselves: they turn
 * what they observe into one of these and hand it to `Roster.apply`. Story 1.8 adds
 * `registry`, story 1.7 `reconcile`; story 1.9 added `sweep` and `historyHealth`.
 */
import type { Health } from "@agent-hub/contract";
import type { Stamp } from "@agent-hub/platform/clock";
import type {
  BackgroundTasksFrame,
  ExitingFrame,
  ReadyFrame,
  StateFrame,
  TurnFrame,
} from "@agent-hub/session-host/protocol";
import type { AgentRow } from "./agents-poller/row.ts";
import type {
  BackgroundFields,
  HookEventName,
  HookMeta,
  ShareFields,
  SubagentFields,
} from "./hook-ingress/meta.ts";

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
  /**
   * FB-54: the derived background-task fields (ids, kinds, cut labels; never a command or the
   * prompt text). Absent for hooks that carry none.
   */
  background?: BackgroundFields;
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
  /** FB-7 part 2: 0.39.x and every pinned action listed (the `release` / `activity` pin). */
  pinned?: boolean;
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
export type HostSignalFrame =
  | ReadyFrame
  | StateFrame
  | TurnFrame
  | BackgroundTasksFrame
  | ExitingFrame
  | LinkLostFrame;

/** One frame from a session host's link (rows HL1–HL4, story 2.2). */
export interface HostSignal {
  kind: "host";
  sessionId: string;
  frame: HostSignalFrame;
  at: Stamp;
}

/**
 * FB-5: the Agent SDK's `customTitle` for one session, read outside the reducer
 * (memory only; null = the SDK has none).
 */
export interface TitleSignal {
  kind: "title";
  sessionId: string;
  customTitle: string | null;
  /** FB-113: the conversation's first start, from the same read; absent: not read. */
  createdAt?: number;
  /**
   * FB-72: the model of the transcript's latest assistant message (memory only); undefined = not
   * read this time, null = the transcript has none yet.
   */
  model?: string | null;
  /** FB-72: the `effort` of the latest assistant row (CLI 2.1.347+), same read rules as `model`. */
  effort?: string | null;
  at: Stamp;
}

/**
 * FB-110: the permission mode a session host told on its own (`settings` frame) or the mode a
 * switch of the hub applied.
 */
export interface ModeSignal {
  kind: "mode";
  sessionId: string;
  /** Null: a switch was taken and nobody says which mode is in effect. */
  mode: string | null;
  /** A switch of the hub, which late hooks must not undo. */
  switched?: boolean;
  at: Stamp;
}

export type Signal =
  | ModeSignal
  | TitleSignal
  | HostSignal
  | PollSignal
  | PollFailedSignal
  | ProbeSignal
  | HookSignal
  | HistoryHealthSignal
  | RegistrySignal;
