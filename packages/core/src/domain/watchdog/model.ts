/**
 * The pure rules of the subagent model (E04 AD-61, AD-62): linking a `SubagentStart` to the
 * parent's pending `Agent` call, confirming the link from `meta.json`, and which end signals
 * apply. No clock, no I/O: every time is passed in, so each rule is tested with injected time.
 */
import type {
  SubagentCounts,
  SubagentEndReason,
  SubagentShape,
  SubagentState,
} from "@agent-hub/contract";
import type { SubagentMeta } from "../../adapters/transcript/subagent-files.ts";

/** A `SubagentStart` takes the oldest pending `Agent` call at most this old (AD-61). */
export const LINK_WINDOW_MS = 2_000;

/** A main-agent `PreToolUse Agent|Task` waiting for its `SubagentStart`. */
export interface PendingCall {
  toolUseId: string;
  runInBackground: boolean | null;
  /** Monotonic ms of the hook. */
  atMono: number;
}

/** `run_in_background` true is background, false foreground, absent unknown. */
export function shapeOfCall(runInBackground: boolean | null): SubagentShape {
  if (runInBackground === true) return "background";
  if (runInBackground === false) return "foreground";
  return "unknown";
}

/**
 * Takes the oldest pending call within `LINK_WINDOW_MS` of `atMono`; calls older than the
 * window are dropped (they can never link). `rest` is what is still pending.
 */
export function claimPending(
  pending: readonly PendingCall[],
  atMono: number,
): { call: PendingCall | null; rest: PendingCall[] } {
  const fresh = pending.filter((call) => atMono - call.atMono <= LINK_WINDOW_MS);
  const [call, ...rest] = fresh;
  return { call: call ?? null, rest };
}

/** What links a subagent to the parent's call. `confirmed` only from `meta.json`. */
export interface LinkState {
  shape: SubagentShape;
  parentToolUseId: string | null;
  confirmed: boolean;
}

/**
 * Applies a `meta.json` read: `requestShape` corrects the shape, `toolUseId` the link. The link
 * is `confirmed` only when both are present (a half-filled file leaves it provisional).
 * No file (null) leaves the state as it is.
 */
export function confirmLink(link: LinkState, meta: SubagentMeta | null): LinkState {
  if (meta === null) return link;
  const shape = meta.requestShape ?? link.shape;
  const parentToolUseId = meta.toolUseId ?? link.parentToolUseId;
  return {
    shape,
    parentToolUseId,
    confirmed: link.confirmed || (meta.toolUseId !== null && meta.requestShape !== null),
  };
}

export interface EndCandidate {
  state: SubagentState;
  shape: SubagentShape;
  parentToolUseId: string | null;
  confirmed: boolean;
}

/**
 * The parent's `PostToolUse`/`PostToolUseFailure` `Agent` ends a subagent only when `meta.json`
 * confirmed a foreground link with that very `tool_use_id`; a provisional link never ends one
 * (AD-62), and a background subagent outlives its parent's call.
 */
export function endsOnParentReturn(candidate: EndCandidate, toolUseId: string): boolean {
  return (
    candidate.state !== "finished" &&
    candidate.confirmed &&
    candidate.shape === "foreground" &&
    candidate.parentToolUseId === toolUseId
  );
}

/** `parent_returned`, or `interrupted` when the failure hook says `is_interrupt`. */
export function returnReason(isInterrupt: boolean): SubagentEndReason {
  return isInterrupt ? "interrupted" : "parent_returned";
}

/**
 * A parent `Stop` whose `background_tasks` list no longer holds a tracked running background
 * subagent ends it (`reconciled`); no list at all (null) changes nothing.
 */
export function omittedByStop(
  candidate: { state: SubagentState; shape: SubagentShape; agentId: string },
  listed: ReadonlySet<string> | null,
): boolean {
  return (
    listed !== null &&
    candidate.state !== "finished" &&
    candidate.shape === "background" &&
    !listed.has(candidate.agentId)
  );
}

/** A later hook reopens a subagent ended by anything but `SubagentStop` (AD-62). */
export function reopensOnHook(state: SubagentState, endReason: SubagentEndReason | null): boolean {
  return state === "finished" && endReason !== "stopped";
}

/** The thresholds the pure rules read; the config's `watchdog*` keys (AD-65). */
export interface WatchdogConfig {
  /** Off: subagents are still tracked, but never marked silent or flagged. */
  enabled: boolean;
  /** Silence from the last sign of life that turns a subagent `silent`. */
  silentMs: number;
  /** Silence from the last sign of life that flags it `flagged_stuck`. */
  flagMs: number;
  /** One tool call open this long (wall) sets `longRunning` (informational). */
  longRunningMs: number;
  /** CPU ms of a tool's processes per sample that count as a sign of life. */
  cpuLifeMs: number;
}

export const DEFAULT_WATCHDOG_CONFIG: WatchdogConfig = {
  enabled: true,
  silentMs: 360_000,
  flagMs: 540_000,
  longRunningMs: 3_600_000,
  cpuLifeMs: 50,
};

/**
 * The state a subagent that is not paused should be in after `sinceSignMs` of silence (measured
 * on the monotonic clock from the last sign of life). Disabled is never silent. A flag needs
 * `flagMs` of silence from the last sign: elapsed time inside a tool alone never counts (AD-65).
 * `status_asked` (story 4.3) counts as silent for this rule.
 */
export function silenceTarget(
  state: SubagentState,
  sinceSignMs: number,
  config: Pick<WatchdogConfig, "enabled" | "silentMs" | "flagMs">,
): SubagentState {
  if (state === "finished") return "finished";
  if (!config.enabled) return "running";
  if (sinceSignMs >= config.flagMs) return "flagged_stuck";
  if (sinceSignMs >= config.silentMs) return state === "status_asked" ? state : "silent";
  return "running";
}

/** The flag's reason: a tool call is open (the flag names the tool) or nothing is. */
export function flagReasonOf(toolOpen: boolean): "tool_no_cpu" | "no_output" {
  return toolOpen ? "tool_no_cpu" : "no_output";
}

/** `Session.subagentCounts` from the states of one session's subagents. */
export function countsOf(states: Iterable<SubagentState>): SubagentCounts {
  const counts: SubagentCounts = { running: 0, silent: 0, flagged: 0 };
  for (const state of states) {
    if (state === "finished") continue;
    counts.running += 1;
    if (state === "silent" || state === "status_asked") counts.silent += 1;
    if (state === "flagged_stuck") counts.flagged += 1;
  }
  return counts;
}
