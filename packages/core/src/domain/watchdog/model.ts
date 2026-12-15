/**
 * The generic pure rules of the subagent watchdog (E04 AD-63 to AD-66, FB-49 AD-108): the
 * thresholds, the silence target, the flag reason, the counts and the status-ask decision. No
 * clock, no I/O: every time is passed in, so each rule is tested with injected time. What decides
 * that a subagent is the same one (linking, `meta.json`) is a provider's and lives with it.
 */
import type { AskReason, SubagentCounts, SubagentShape, SubagentState } from "@agent-hub/contract";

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
