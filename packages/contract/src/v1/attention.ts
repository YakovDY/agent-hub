import { z } from "zod";
import { CommandAccepted, CommandBase } from "./commands.ts";
import { Time } from "./common.ts";

/**
 * E03 (Attention & approvals) additions to API v1 (AD-50, AD-51, AD-54): attention requests,
 * their summaries (the only form in the snapshot, events and the ring buffer), their display
 * detail (by request only, while open), the `attention.answer` command and its events.
 */

/** `att_` + ULID. */
export const AttentionId = z.string().regex(/^att_[0-9A-HJKMNP-TV-Z]{26}$/);
export type AttentionId = z.infer<typeof AttentionId>;

/** `question` = AskUserQuestion (story 3.3). Open enum. */
export const AttentionKind = z.enum(["permission", "question"]);
export type AttentionKind = z.infer<typeof AttentionKind>;

/** The PRD's noun states; the core's internal `answering` claim never reaches the wire. */
export const AttentionState = z.enum(["open", "answered_in_hub", "answered_elsewhere", "gone"]);
export type AttentionState = z.infer<typeof AttentionState>;

/** How a hub answer would travel now (AD-54). */
export const AttentionChannel = z.enum(["host", "hook", "route", "none"]);
export type AttentionChannel = z.infer<typeof AttentionChannel>;

/** Where the user can still answer when `channel` is `none` (AD-56). Open enum. */
export const AnswerAt = z.enum(["phpstorm", "terminal", "background", "host"]).nullable();
export type AnswerAt = z.infer<typeof AnswerAt>;

export const ResolvedBy = z
  .enum(["hub", "elsewhere", "session_end", "interrupt", "reconcile"])
  .nullable();
export type ResolvedBy = z.infer<typeof ResolvedBy>;

export const AttentionDecision = z.enum(["allow", "deny"]).nullable();
export type AttentionDecision = z.infer<typeof AttentionDecision>;

/** Metadata only: safe for the snapshot, events and the ring buffer (AD-51). */
export const AttentionSummary = z.object({
  id: AttentionId,
  sessionId: z.string(),
  projectId: z.string(),
  /** Subagent id; null for the main agent. */
  agentId: z.string().nullable(),
  kind: AttentionKind,
  /** Claude tool name (e.g. Bash, Edit, mcp__x__y). */
  toolName: z.string(),
  /** Null until matched (AD-50); host requests carry it from the start. */
  toolUseId: z.string().nullable(),
  state: AttentionState,
  channel: AttentionChannel,
  /** `state` is `open` and `channel` is not `none`. */
  answerable: z.boolean(),
  answerAt: AnswerAt,
  /**
   * FB-49 P12: a plugin's own code (a key of its `texts`, shown before `answerAt`) naming where
   * the request can be answered when the hub cannot. Additive: absent for an answerable request
   * and for a plugin that sends none.
   */
  answerAtCode: z.string().max(64).nullable().optional(),
  openedAt: Time,
  resolvedAt: Time.nullable(),
  resolvedBy: ResolvedBy,
  /** Only for hub answers. */
  decision: AttentionDecision,
  /** The paired device that answered (`answered_in_hub`), while it is still paired. */
  deviceName: z.string().nullable(),
});
export type AttentionSummary = z.infer<typeof AttentionSummary>;

/**
 * Longest text of a suggestion. A suggestion is shown in full or not offered: a text that would
 * be longer is never cut.
 */
export const ATTENTION_SUGGESTION_TEXT_MAX = 4000;

/** One Claude Code permission suggestion whose `destination` is `session` (AD-54). */
export const AttentionSuggestion = z.object({
  suggestionId: z.string(),
  /** Short text the core built from the suggestion (e.g. "Allow all edits for this session"). */
  label: z.string(),
  /**
   * What kind of change it is, so a client can word it in its own language. Additive to v1:
   * details stored by an older core run lack it and read as `other`.
   */
  scope: z.enum(["edits", "rules", "dirs", "mode", "other"]).default("other"),
  /** The rule, directories, mode or type it names; `null` for all edits or when unknown. */
  subject: z.string().nullable().default(null),
});
export type AttentionSuggestion = z.infer<typeof AttentionSuggestion>;

export const AttentionQuestion = z.object({
  question: z.string(),
  header: z.string().nullable(),
  multiSelect: z.boolean(),
  options: z.array(
    z.object({
      label: z.string(),
      description: z.string().nullable(),
    }),
  ),
});
export type AttentionQuestion = z.infer<typeof AttentionQuestion>;

/** Most UTF-8 bytes of `AttentionDetail.inputText`; beyond it `cut` is true. */
export const ATTENTION_INPUT_TEXT_BYTES = 64 * 1024;

/**
 * Display content of an open request (agent-supplied: render as text only, AD-48). Never in
 * events or the snapshot; null once the request left `open` (spine AD-18).
 */
export const AttentionDetail = z.object({
  /** Claude Code's own title when the host gave one. */
  title: z.string().nullable(),
  description: z.string().nullable(),
  /** Tool input as text (Bash command; Edit/Write path and text; else pretty JSON). */
  inputText: z.string(),
  cut: z.boolean(),
  /** `kind` question only; empty otherwise. */
  questions: z.array(AttentionQuestion),
  /** Session-scope suggestions only (AD-54). */
  suggestions: z.array(AttentionSuggestion),
});
export type AttentionDetail = z.infer<typeof AttentionDetail>;

/** `GET /api/v1/attention/{attentionId}`. */
export const Attention = z.object({
  summary: AttentionSummary,
  detail: AttentionDetail.nullable(),
});
export type Attention = z.infer<typeof Attention>;

/** `GET /api/v1/attention?state=open|recent&limit`. */
export const AttentionList = z.object({
  items: z.array(AttentionSummary),
});
export type AttentionList = z.infer<typeof AttentionList>;

/** `?limit` of the list route. */
export const ATTENTION_LIST_LIMIT = Object.freeze({ min: 1, max: 500, default: 200 });

/** The deny message the agent gets when the user typed none. */
export const DEFAULT_DENY_MESSAGE = "Denied in agent-hub";

/**
 * `attention.answer` (AD-50, AD-54): first answer wins. Accepted means the channel confirmed
 * the answer within `hostCommandTimeoutMs`. `suggestionId` only with `allow` and only for a
 * suggestion the detail offered; `answers` only for questions (story 3.3); `message` goes to
 * the agent on deny and is never stored. Rejections: `attention_not_found` 404,
 * `already_resolved` 409 (`details.state`, `details.resolvedBy`), `not_answerable` 422
 * (`details.answerAt`), `bad_request` / `invalid_answers` 400, `channel_failed` 502.
 */
export const AttentionAnswer = CommandBase.extend({
  attentionId: z.string(),
  behavior: z.enum(["allow", "deny"]),
  message: z.string().max(4000).optional(),
  answers: z.record(z.string(), z.string().min(1).max(4000)).optional(),
  suggestionId: z.string().optional(),
});
export type AttentionAnswer = z.infer<typeof AttentionAnswer>;

export const AnswerResult = z.object({
  attention: AttentionSummary,
});
export type AnswerResult = z.infer<typeof AnswerResult>;

export const AttentionAnswerAccepted = CommandAccepted(AnswerResult);
export type AttentionAnswerAccepted = z.infer<typeof AttentionAnswerAccepted>;

/** `attention.opened`, `attention.updated`, `attention.resolved`: the summary only (AD-51). */
export const AttentionEventData = z.object({
  attention: AttentionSummary,
});
export type AttentionEventData = z.infer<typeof AttentionEventData>;
