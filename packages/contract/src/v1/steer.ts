import { z } from "zod";
import { Time } from "./common.ts";
import { UploadId, UploadKind } from "./uploads.ts";

/**
 * E02 (Steer & launch) additions to API v1: the conversation item model, its pages and the
 * conversation frames of the event socket (AD-38). Story 2.1 holds the read side only.
 */

/** Field limits of a `ConversationItem` (AD-38), in UTF-8 bytes. */
export const CONVERSATION_LIMITS = {
  /** `text` of user, assistant and notice items. */
  textBytes: 64 * 1024,
  /** `tool.inputPreview`. */
  previewBytes: 2 * 1024,
  /** `result.summary`. */
  summaryBytes: 2 * 1024,
} as const;

/** `?limit` of the conversation routes, in items (not SDK messages). */
export const CONVERSATION_PAGE_LIMIT = { min: 1, max: 500, default: 200 } as const;

/** Live conversation subscriptions one event socket may hold at once. */
export const MAX_SUBSCRIPTIONS_PER_SOCKET = 4;

export const ConversationItemKind = z.enum([
  "user_text",
  "assistant_text",
  "thinking",
  "tool_call",
  "tool_result",
  "subagent_link",
  "system_notice",
  /** FB-72: the user switched the model or the effort (see `ConversationSettingChange`). */
  "setting_change",
  /** FB-85: a question the agent asked the user (`AskUserQuestion`) and, later, its answer. */
  "question",
  "unrecognized",
]);
export type ConversationItemKind = z.infer<typeof ConversationItemKind>;

/** `user_text` only: who wrote it. `hub` arrives with story 2.7. */
export const ConversationOrigin = z.enum(["hub", "elsewhere", "agent"]);
export type ConversationOrigin = z.infer<typeof ConversationOrigin>;

/**
 * FB-113, `user_text` only: what wrote the text. `person`: somebody typed it, in the hub or a
 * terminal (slash commands and `!` commands included); `system`: text the agent program or the
 * hub injected (notifications, reminders, the summary after a compaction, the session guard, the
 * hub's status asks); `agent`: another agent wrote it.
 */
export const ConversationAuthor = z.enum(["person", "system", "agent"]);
export type ConversationAuthor = z.infer<typeof ConversationAuthor>;

export const SubagentStatus = z.enum(["running", "done", "failed"]);
export type SubagentStatus = z.infer<typeof SubagentStatus>;

/**
 * FB-62 S3: one file the user attached through the hub, read from the `<hub-attachments>` block
 * of a hub-sent `user_text` (the block itself is stripped from `text`). `expiresAt` lets an open
 * chat flip to "expired" on time; `expired` is the core's view at read time (row missing or
 * deleted, file gone, or past `expiresAt`). `preview` is true for a not-expired image the chat
 * may fetch through `GET /api/v1/uploads/{id}/content`.
 */
export const ConversationAttachment = z.object({
  uploadId: UploadId,
  name: z.string(),
  kind: UploadKind,
  bytes: z.number().int().min(0),
  expiresAt: Time,
  expired: z.boolean(),
  preview: z.boolean(),
});
export type ConversationAttachment = z.infer<typeof ConversationAttachment>;

/**
 * FB-72: one switch of the session's model or effort, shown as a user-side action at its moment.
 * Model switches come from the transcript's `/model` local-command rows (`from` is the model of
 * the assistant message before it, null when the read does not reach back that far; `to` is the
 * resolved model id, else the typed value); effort switches come from the hub's own per-session
 * records (`source: "hub"`) or from an `/effort` local command typed elsewhere. `to: null` on the
 * effort axis means the model default again. `source` says where the switch was made.
 */
export const ConversationSettingChange = z.object({
  axis: z.enum(["model", "effort"]),
  from: z.string().nullable(),
  to: z.string().nullable(),
  source: z.enum(["hub", "elsewhere"]),
  /** Hub switches only: the device that made it (tooltip "з телефона"). */
  deviceId: z.string().nullable().optional(),
});
export type ConversationSettingChange = z.infer<typeof ConversationSettingChange>;

/**
 * FB-110: one switch of the session's permission mode made in the hub, on a `setting_change` item
 * that carries no `setting` (an older client draws nothing for it). Modes are the agent's own
 * names (open strings); `from: null` when the mode before was not known.
 */
export const ConversationPermissionChange = z.object({
  from: z.string().nullable(),
  to: z.string(),
  source: z.enum(["hub", "elsewhere"]),
  /** Hub switches only: the device that made it. */
  deviceId: z.string().nullable().optional(),
});
export type ConversationPermissionChange = z.infer<typeof ConversationPermissionChange>;

/** FB-85: one option of a question. */
export const ConversationQuestionOption = z.object({
  label: z.string(),
  description: z.string(),
});
export type ConversationQuestionOption = z.infer<typeof ConversationQuestionOption>;

/** FB-85: one question of an `AskUserQuestion` call. */
export const ConversationQuestionAsk = z.object({
  question: z.string(),
  header: z.string(),
  multiSelect: z.boolean(),
  options: z.array(ConversationQuestionOption),
});
export type ConversationQuestionAsk = z.infer<typeof ConversationQuestionAsk>;

/** FB-85: the answer to one question, as the agent received it (the labels, or the user's own text). */
export const ConversationQuestionAnswer = z.object({
  question: z.string(),
  /** The chosen label(s), or the user's own text; "" when no option was selected. */
  answer: z.string(),
  /** The user's notes on the question, shown as the user's own text. */
  notes: z.string().optional(),
  /** The user skipped this question. */
  skipped: z.boolean().optional(),
});
export type ConversationQuestionAnswer = z.infer<typeof ConversationQuestionAnswer>;

/**
 * FB-85: a question the agent asked the user, one item per phase, both with the same `toolUseId`.
 * The call's item (`state: waiting`) carries `questions`; the result's item (`answered` with
 * `answers`, or `declined`: an error result, or "The user did not answer the questions.") is sent when the
 * answer arrives (a streamed item is never re-sent), and a client shows the pair as one card
 * (`resolveQuestion` in `question-answers.ts`). A result item may have no `questions` when the
 * call is not part of the read. `answeredAt` says where the user answered when the provider
 * knows it (`hub`: through the hub's request; `elsewhere`: the terminal or the IDE), else null.
 * Other providers fill the same item for their own ask-the-user tool.
 */
export const ConversationQuestion = z.object({
  toolUseId: z.string(),
  state: z.enum(["waiting", "answered", "declined"]),
  questions: z.array(ConversationQuestionAsk),
  answers: z.array(ConversationQuestionAnswer),
  answeredAt: z.enum(["hub", "elsewhere"]).nullable().optional(),
  /**
   * Result item only: a form the mapping did not split into per-question answers, kept as the
   * raw text (`The user responded: ...`, a text it does not know) or the text the user wrote
   * with a request for more questions; never claims `declined`.
   */
  note: z.string().optional(),
  /** Result item only: the user asked for more questions, or did not answer in time (away). */
  mode: z.enum(["more_questions", "no_response"]).optional(),
});
export type ConversationQuestion = z.infer<typeof ConversationQuestion>;

/**
 * The hub's own model of one transcript unit (spine AD-7, AD-38): one item per content block
 * of an SDK message, `itemId = <message uuid>:<block index>`, stable across reads. Unknown
 * shapes become `unrecognized`, never an error. Text is Markdown source and is rendered
 * without raw HTML (AD-48).
 */
export const ConversationItem = z.object({
  itemId: z.string(),
  kind: ConversationItemKind,
  /** The message's timestamp, when the transcript has one. */
  at: Time.nullable(),
  /** The subagent that produced it (subagent traces only). */
  agentId: z.string().nullable(),
  parentToolUseId: z.string().nullable(),
  /** Some field was cut to the item limits. */
  cut: z.boolean(),
  /** `user_text` only. */
  origin: ConversationOrigin.nullable().optional(),
  /**
   * `user_text` only (FB-113). Null: the provider cannot tell; absent: it does not say (an older
   * hub or plugin). Neither means a person.
   */
  author: ConversationAuthor.nullable().optional(),
  /** `user_text`, `assistant_text`, `system_notice`. */
  text: z.string().optional(),
  /**
   * `user_text` the hub sent as one of its fixed status asks (FB-87); the hub's own conversation
   * view leaves it out, the agent's answer stays. Absent otherwise.
   */
  statusAsk: z.boolean().optional(),
  /**
   * `user_text` that another agent sent into the session (the record's own marker, Claude's
   * `origin.kind: "peer"`; FB-3): the hub's own conversation view and outline leave it out, the
   * agent's answer stays. Absent otherwise and for providers without the marker.
   */
  peer: z.boolean().optional(),
  /** `user_text` the hub sent with files (FB-62): the attachments its block named. */
  attachments: z.array(ConversationAttachment).optional(),
  /**
   * `assistant_text` only: a short progress note the agent shows mid-turn (FB-63), stored by
   * Claude Code as a `thinking` block; shown like assistant text, muted. Absent otherwise.
   */
  update: z.boolean().optional(),
  /** `thinking`: a marker only; private reasoning text is never sent. */
  thinking: z
    .object({
      redacted: z.boolean(),
      chars: z.number().int().min(0),
    })
    .optional(),
  tool: z
    .object({
      toolUseId: z.string(),
      name: z.string(),
      /** JSON of the input, cut to 2 KiB. */
      inputPreview: z.string(),
      /** Paths named by the input (`file_path`, `path`, `notebook_path`). */
      filePaths: z.array(z.string()).optional(),
    })
    .optional(),
  result: z
    .object({
      toolUseId: z.string(),
      isError: z.boolean(),
      /** Text content cut to 2 KiB; images and documents as `[image]` / `[document]`. */
      summary: z.string(),
    })
    .optional(),
  subagent: z
    .object({
      toolUseId: z.string(),
      /** Known once the trace exists or the result named it. */
      agentId: z.string().nullable(),
      agentType: z.string().nullable(),
      description: z.string().nullable(),
      status: SubagentStatus,
    })
    .optional(),
  notice: z
    .object({
      /** e.g. `compact_boundary`, `interrupted`, `api_error` (open). */
      subtype: z.string(),
    })
    .optional(),
  /** `setting_change` only (FB-72). */
  setting: ConversationSettingChange.optional(),
  /** `setting_change` only (FB-110): a permission mode switch; `setting` is then absent. */
  permissionChange: ConversationPermissionChange.optional(),
  /** `question` only (FB-85). */
  question: ConversationQuestion.optional(),
  /** `unrecognized` only: the SDK message type and the subtype (or block type). */
  raw: z
    .object({
      type: z.string(),
      subtype: z.string().nullable(),
    })
    .optional(),
});
export type ConversationItem = z.infer<typeof ConversationItem>;

/**
 * `GET /api/v1/sessions/{id}/conversation` and the subagent route: one page of items in
 * chronological order, newest page first.
 */
export const ConversationPage = z.object({
  sessionId: z.string(),
  /** Set for a subagent trace. */
  agentId: z.string().nullable(),
  items: z.array(ConversationItem),
  /** Pass as `before` to read further back; null at the start. */
  olderCursor: z.string().nullable(),
  /** The last item of the conversation at read time (newest page only). */
  headItemId: z.string().nullable(),
  live: z.boolean(),
  /** FB-90: the main conversation's session is removed from the hub's list (absent: not). */
  removed: z.boolean().optional(),
  /**
   * FB-101: where the session belongs and what the history lists it as, for the chat header of a
   * session the hub's list lacks (opened from the history, by a link or after a reload). The
   * main conversation and a subagent trace carry it; the title is the history list's (the hub's
   * own name first), null when none is known. Absent from a plugin's own pages.
   */
  session: z.object({ projectId: z.string(), title: z.string().nullable() }).optional(),
  /**
   * Some item on this page was cut to the size limits (that item has `cut: true`), and nothing
   * else: it says nothing about missing history, which is `olderCursor` and `historyStartsAt`.
   */
  truncated: z.boolean(),
  /**
   * FB-113: earlier history of the conversation is known to be missing and cannot be read; the
   * oldest readable item is from this time. Sent only on the page that reaches that item
   * (`olderCursor` null). Absent: the conversation is complete, or nothing is known about it.
   */
  historyStartsAt: Time.optional(),
  /**
   * Provider v2 `conversation.page{after}` and API v1 `?after=` (FB-83) only: the `after` item is gone (compaction,
   * rewrite) or more arrived than one page carries, so `items` is the newest page, not the
   * continuation. A plugin may leave them out; API v1 always sends them.
   */
  reset: z.boolean().optional(),
});
export type ConversationPage = z.infer<typeof ConversationPage>;

/** Limits of the outline route (FB-17): `?q` in characters after trimming, entry text, entries. */
export const CONVERSATION_OUTLINE_LIMITS = {
  queryMin: 2,
  queryMax: 200,
  textChars: 160,
  /** Entries without `q`: the latest this many user messages. */
  userEntries: 1000,
  /** Entries with `q`. */
  matchEntries: 200,
} as const;

export const ConversationOutlineEntry = z.object({
  itemId: z.string(),
  kind: z.enum(["user_text", "assistant_text"]),
  at: Time.nullable(),
  /** Without `q`: the first line of the user's message; with `q`: a snippet around the first hit. */
  text: z.string(),
});
export type ConversationOutlineEntry = z.infer<typeof ConversationOutlineEntry>;

/**
 * `GET /api/v1/sessions/{id}/conversation/outline[?q=]` (FB-17): over the whole transcript,
 * the user's messages in order (no `q`), or the matches of `q` newest first. Only what the
 * user typed and what the agent said to the user; never tool, thinking, notice, subagent or
 * injected text. `more` is true when entries were left out of the limit.
 */
export const ConversationOutline = z.object({
  sessionId: z.string(),
  entries: z.array(ConversationOutlineEntry),
  more: z.boolean(),
});
export type ConversationOutline = z.infer<typeof ConversationOutline>;

/**
 * Client to core: live conversation items for one session (at most 4 per socket). The core
 * first sends every item after `after` (nothing when `after` is the head), then live ones.
 * After a reconnect the client passes the last `itemId` it holds.
 */
export const SubscribeFrame = z.object({
  op: z.literal("subscribe"),
  sessionId: z.string().min(1).max(128),
  after: z.string().max(512).nullable().optional(),
});
export type SubscribeFrame = z.infer<typeof SubscribeFrame>;

export const UnsubscribeFrame = z.object({
  op: z.literal("unsubscribe"),
  sessionId: z.string().min(1).max(128),
});
export type UnsubscribeFrame = z.infer<typeof UnsubscribeFrame>;

/**
 * Core to client, unsequenced (it carries content, which the replay buffer must not hold).
 * `reset: true`: the client reloads the page (the transcript was rewritten, or `after` is
 * unknown, or the catch-up is too large for one socket).
 */
export const ConversationFrame = z.object({
  op: z.literal("conversation"),
  sessionId: z.string(),
  items: z.array(ConversationItem),
  headItemId: z.string().nullable(),
  reset: z.boolean(),
});
export type ConversationFrame = z.infer<typeof ConversationFrame>;

/**
 * Acknowledges `subscribe` (`active`, or `refused` with a reason: `session_not_found`,
 * `too_many_subscriptions`, open) and `unsubscribe` (`ended`).
 */
export const SubscriptionFrame = z.object({
  op: z.literal("subscription"),
  sessionId: z.string(),
  status: z.enum(["active", "ended", "refused"]),
  reason: z.string().optional(),
});
export type SubscriptionFrame = z.infer<typeof SubscriptionFrame>;

/** The conversation frames a client may receive besides control frames and events. */
export const ConversationStreamFrame = z.discriminatedUnion("op", [
  ConversationFrame,
  SubscriptionFrame,
]);
export type ConversationStreamFrame = z.infer<typeof ConversationStreamFrame>;

/**
 * What the router can do for a session right now (AD-40), published on every `Session`.
 * Interfaces enable their controls from it and never from holder logic of their own.
 */
export const SteerCapabilities = z.object({
  message: z.boolean(),
  interrupt: z.boolean(),
  /** True only when the session is not live and nothing holds it. */
  continue: z.boolean(),
  /** True only for a session that a reachable hub session host holds. */
  stop: z.boolean(),
  /**
   * True only for an idle plugin-held session whose pinned Swttch route offers `release`:
   * `sessions.continue` with `takeOver: true` can then move it into the hub (FB-7). Absent = false.
   */
  takeOver: z.boolean().optional(),
  /**
   * FB-72: the model can be switched now (`sessions.setModel`): a hub-hosted live session, or a
   * not-live one that `sessions.continue` would resume (the choice rides the continue). Absent
   * = false.
   */
  model: z.boolean().optional(),
  /** FB-72: the effort can be switched now; same rules, no plugin route has an effort action. */
  effort: z.boolean().optional(),
  /**
   * FB-72: why `model` / `effort` are false (open enum): `plugin_no_set_model`,
   * `plugin_no_effort`, `terminal_session`, `watch_only`, `host_too_old`, `host_unreachable`,
   * `background_session`. Null when both can be switched; absent from an older core.
   */
  settingsReason: z.string().nullable().optional(),
  /**
   * FB-110: the permission mode can be switched now (`sessions.setPermissionMode`): a hub-hosted
   * live session, a PhpStorm one whose plugin offers it, or a not-live one that
   * `sessions.continue` would resume (the choice rides the continue). Absent = false.
   */
  permissionMode: z.boolean().optional(),
  /**
   * FB-110: why `permissionMode` is false (open enum): `plugin_no_set_permission_mode`,
   * `terminal_session`, `background_session`, `watch_only`, `host_unreachable`,
   * `plugin_route_failing`. Null when it can be switched; absent from an older core.
   */
  permissionModeReason: z.string().nullable().optional(),
  /**
   * Why `message`/`interrupt` are false (open enum): `not_live`, `terminal_session`,
   * `background_session`, `plugin_route_missing`, `plugin_route_failing`, `host_unreachable`,
   * `watch_only` (a session of a configured provider plugin, FB-15).
   */
  reason: z.string().nullable(),
});
export type SteerCapabilities = z.infer<typeof SteerCapabilities>;

/**
 * Permission mode of a launched agent. Omitted = the user's settings decide.
 * `bypassPermissions` is refused with `bad_request` unless config `allowBypassLaunch` is true.
 */
export const PermissionMode = z.enum([
  "default",
  "acceptEdits",
  "plan",
  "auto",
  "bypassPermissions",
]);
export type PermissionMode = z.infer<typeof PermissionMode>;

/** Result of `sessions.sendMessage` and `sessions.interrupt`: the channel that took it. */
export const SendResult = z.object({
  delivery: z.enum(["host", "plugin"]),
  /** `msg_<ULID>` for a message; null for an interrupt. */
  messageId: z.string().nullable(),
  /**
   * FB-120: the agent's own id of the delivered message; its conversation items have
   * `itemId` `<agentMessageId>:<block index>`. Absent: the channel or an older hub gives none.
   */
  agentMessageId: z.string().optional(),
});
export type SendResult = z.infer<typeof SendResult>;

/** Most characters of a message or a launch prompt (the 64 KiB body limit applies as well). */
export const MESSAGE_TEXT_MAX = 100_000;
