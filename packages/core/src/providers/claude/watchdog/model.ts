/**
 * The pure rules of the subagent model (E04 AD-61, AD-62): linking a `SubagentStart` to the
 * parent's pending `Agent` call, confirming the link from `meta.json`, and which end signals
 * apply. No clock, no I/O: every time is passed in, so each rule is tested with injected time.
 */
import type {
  AskReason,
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
  /** Automatic status ask (OQ-E04-1): off by default. */
  autoAsk: boolean;
  /** Silence from the last sign of life at which the automatic ask is due (before the flag). */
  askMs: number;
  /** Automatic asks per local day over all sessions (a manual ask is not capped). */
  askDailyCap: number;
}

export const DEFAULT_WATCHDOG_CONFIG: WatchdogConfig = {
  enabled: true,
  silentMs: 360_000,
  flagMs: 540_000,
  longRunningMs: 3_600_000,
  cpuLifeMs: 50,
  autoAsk: false,
  askMs: 360_000,
  askDailyCap: 20,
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

/** The parts of the router's `steer` the ask rules read. */
export interface AskSteer {
  message: boolean;
  reason: string | null;
}

/** Everything `askDecision` reads (AD-66); the domain gathers it, the rule is pure. */
export interface AskInput {
  origin: "manual" | "auto";
  shape: SubagentShape;
  state: SubagentState;
  /** An ask already went in the open episode. */
  episodeAsked: boolean;
  /** An ask of this subagent is being sent now. */
  inFlight: boolean;
  /** The parent session is live (not asleep, not ended). */
  live: boolean;
  /** The parent session's state (`working`, `waiting`, `idle`, `asleep`, `ended`). */
  sessionState: string;
  /**
   * The main agent's turn ended (its `Stop` hook) and it did nothing since: it only waits for
   * background work. A host session stays `working` for as long as a background subagent runs, so
   * this counts as idle for the automatic ask (a manual ask never needs it).
   */
  turnEnded: boolean;
  steer: AskSteer;
  /** The main agent has an open `Agent` call (it is blocked inside a subagent call). */
  openAgentCall: boolean;
  /** A non-finished foreground or `unknown` sibling subagent runs in the same session. */
  fgSibling: boolean;
  /** `watchdogAutoAsk` (automatic only). */
  autoAsk: boolean;
  /** The first silence after a core restart or wake (automatic only). */
  afterReconcile: boolean;
  /** Automatic asks still allowed today (automatic only). */
  capLeft: number;
}

export type AskDecision =
  | { ok: true }
  | {
      ok: false;
      reason: AskReason;
      /** `no_message_channel`: the router's reason (`terminal_session`, ...). */
      steerReason?: string;
      /** Automatic only: the parent is `working`, so the ask waits for it to turn idle. */
      defer?: boolean;
    };

const refusal = (reason: AskReason, steerReason?: string): AskDecision =>
  steerReason === undefined ? { ok: false, reason } : { ok: false, reason, steerReason };

/**
 * Whether a status ask can go now (AD-66). First hit wins: automatic is off; parent not live or
 * asleep; foreground or `unknown` subagent; not silent or flagged; an ask already went or is in
 * flight; no message channel; parent waiting, inside a foreground `Agent` call or with a
 * foreground sibling. Automatic then adds `after_restart` and `daily_cap`, and a `working`
 * parent that is mid-turn defers (a manual ask reaches it at its next tool round).
 */
export function askDecision(input: AskInput): AskDecision {
  const auto = input.origin === "auto";
  if (auto && !input.autoAsk) return refusal("auto_ask_off");
  if (!input.live || input.sessionState === "asleep" || input.sessionState === "ended") {
    return refusal("session_not_live");
  }
  if (input.shape !== "background") return refusal("parent_in_subagent_call");
  if (
    input.state !== "silent" &&
    input.state !== "status_asked" &&
    input.state !== "flagged_stuck"
  ) {
    return refusal("not_silent");
  }
  if (input.episodeAsked || input.inFlight) return refusal("already_asked");
  if (!input.steer.message) return refusal("no_message_channel", input.steer.reason ?? undefined);
  if (input.sessionState === "waiting" || input.openAgentCall || input.fgSibling) {
    return refusal("parent_busy");
  }
  if (auto) {
    if (input.afterReconcile) return refusal("after_restart");
    if (input.capLeft <= 0) return refusal("daily_cap");
    if (input.sessionState === "working" && !input.turnEnded) {
      return { ok: false, reason: "parent_busy", defer: true };
    }
  }
  return { ok: true };
}

/** `HH:MM` in the core's local time. */
function localClock(wall: number): string {
  const date = new Date(wall);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The fixed AD-66 text: names only the subagent's type, its local start time and the silent minutes. */
export function askText(input: { agentType: string; startedAt: number; silentMs: number }): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is stripped
  const type = input.agentType.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 128);
  const minutes = Math.max(1, Math.floor(input.silentMs / 60_000));
  return `agent-hub status check: your background agent ${type} (started ${localClock(input.startedAt)}) has shown no activity for ${minutes} min. Check on it with your own tools and reply in one line; change nothing else.`;
}
