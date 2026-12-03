import { z } from "zod";
import { Time } from "./common.ts";

/**
 * E04 (Subagent watchdog) additions to API v1 (AD-61, AD-65, AD-69): a subagent summary for the
 * snapshot and `subagent.updated`, and the counts on `Session`. Metadata only (spine AD-18): no
 * trace text, tool input, agent description or reply to an ask appears anywhere here.
 * Story 4.1 delivers the tree (`running`/`finished`); the silence fields carry neutral values
 * until stories 4.2 to 4.4.
 */

/** Spine AD-15 states (AD-65). Open enum. */
export const SubagentState = z.enum([
  "running",
  "silent",
  "status_asked",
  "flagged_stuck",
  "finished",
]);
export type SubagentState = z.infer<typeof SubagentState>;

/** From the parent's Agent call (`run_in_background`) and `meta.json` `requestShape` (AD-61). */
export const SubagentShape = z.enum(["foreground", "background", "unknown"]);
export type SubagentShape = z.infer<typeof SubagentShape>;

/** AD-62. Open enum. */
export const SubagentEndReason = z.enum([
  "stopped",
  "parent_returned",
  "interrupted",
  "session_gone",
  "reconciled",
]);
export type SubagentEndReason = z.infer<typeof SubagentEndReason>;

export const FlagReason = z.enum(["no_output", "tool_no_cpu"]);
export type FlagReason = z.infer<typeof FlagReason>;

/**
 * Why an ask cannot go (manual: `ask.reason`; automatic: the logged `ask_skipped` reason).
 * AD-66. Open enum.
 */
export const AskReason = z.enum([
  "parent_in_subagent_call",
  "parent_busy",
  "already_asked",
  "session_not_live",
  "no_message_channel",
  "daily_cap",
  "auto_ask_off",
  "not_silent",
  /** The first silence after a core restart or Mac wake is never asked automatically. */
  "after_restart",
]);
export type AskReason = z.infer<typeof AskReason>;

/** The open silence episode, else the last one, else null (stories 4.2 to 4.4 fill it). */
export const SubagentEpisode = z.object({
  episodeId: z.string(),
  silentSince: Time,
  askedAt: Time.nullable(),
  askSkipped: AskReason.nullable(),
  flaggedAt: Time.nullable(),
  flagReason: FlagReason.nullable(),
  falseAlarm: z.boolean(),
  endedAt: Time.nullable(),
  outcome: z.enum(["flagged", "recovered", "finished", "reset"]).nullable(),
});
export type SubagentEpisode = z.infer<typeof SubagentEpisode>;

export const SubagentSummary = z.object({
  sessionId: z.string(),
  agentId: z.string(),
  projectId: z.string(),
  /** Shown as text. */
  agentType: z.string().max(128),
  shape: SubagentShape,
  parentToolUseId: z.string().nullable(),
  state: SubagentState,
  activity: z.object({
    /** E01 activity kinds (spine AD-16): thinking, writing, searching, running, calling_user. */
    kind: z.string(),
    since: Time,
    tool: z.string().nullable(),
  }),
  /** The subagent's open tool call, else null; `cpuActive` comes with story 4.2 (false here). */
  inTool: z
    .object({
      name: z.string(),
      since: Time,
      cpuActive: z.boolean(),
    })
    .nullable(),
  longRunning: z.boolean(),
  startedAt: Time,
  endedAt: Time.nullable(),
  endReason: SubagentEndReason.nullable(),
  lastSignAt: Time,
  silentSince: Time.nullable(),
  episode: SubagentEpisode.nullable(),
  /** Whether `subagents.askStatus` would be accepted now (AD-66). */
  ask: z.object({
    possible: z.boolean(),
    reason: AskReason.nullable(),
  }),
});
export type SubagentSummary = z.infer<typeof SubagentSummary>;

/** `Session.subagentCounts`; `session.updated` fires when it changes. */
export const SubagentCounts = z.object({
  /** Not finished (running, silent, status_asked, flagged_stuck). */
  running: z.number().int().min(0),
  /** `silent` or `status_asked`. */
  silent: z.number().int().min(0),
  flagged: z.number().int().min(0),
});
export type SubagentCounts = z.infer<typeof SubagentCounts>;

/** `subagent.updated`: the full summary after any change, including tracked and finished. */
export const SubagentEventData = z.object({
  subagent: SubagentSummary,
});
export type SubagentEventData = z.infer<typeof SubagentEventData>;
