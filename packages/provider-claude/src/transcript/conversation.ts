/**
 * The conversation part of `providers/claude/transcript` (AD-7, AD-38): a session's (or one
 * subagent's) messages read in-process through the Agent SDK's `getSessionMessages`,
 * `listSubagents` and `getSubagentMessages` (no CLI spawn, no JSONL parsing here), mapped to
 * the hub's own `ConversationItem` model. It is the only place the hub reads conversation
 * content, every call is scoped to one session id and always passes `dir`.
 *
 * Mapping (one item per content block, `itemId = <uuid>:<blockIndex>`):
 * - user string content or `text` block → `user_text` (`origin: agent` when the message has a
 *   `parent_tool_use_id` or belongs to a subagent trace, else `elsewhere`); text starting with
 *   `[Request interrupted by user` → `system_notice {interrupted}`; `tool_result` →
 *   `tool_result`; `image`/`document` → `user_text` `[image]`/`[document]`.
 * - assistant `text` → `assistant_text`; `thinking`/`redacted_thinking` → `thinking` (a
 *   marker: `{redacted, chars}`; private reasoning text never leaves this module); a non-empty
 *   `thinking` block of an entry whose `thinkingDisplay` is `updates` (or absent: the SDK drops
 *   that field, FB-63) → `assistant_text {update: true}`, a note Claude Code shows the user;
 *   `tool_use`
 *   `Agent`/`Task` → `subagent_link`, other `tool_use` → `tool_call`.
 * - `system` rows → `system_notice {subtype}` (with `text` when the row has string content).
 * - anything else → `unrecognized {raw: {type, subtype}}`, never an error.
 * - A top-level user text is `origin: hub` when `MapOptions.hubOrigin` knows its message uuid or
 *   the SHA-256 of its full (uncut) text as hub-sent (AD-46), else `elsewhere`.
 *
 * Text is cut at 64 KiB, tool input previews and result summaries at 2 KiB (UTF-8 bytes, at a
 * character boundary); a cut sets `cut: true`. The SDK is imported lazily on the first read.
 */
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { CONVERSATION_LIMITS, type ConversationItem, isStatusAsk } from "@agent-hub/contract";
import type { HubRecords } from "@agent-hub/contract/provider/v2";
import { defaultTranscriptRoot } from "../conversation-watch.ts";
import { type AttachmentOptions, foldAttachments } from "./attachments.ts";
import { authorOf, type RecordMarks, recordMarks } from "./author.ts";
import { parseSetModelText } from "./model.ts";
import {
  looksLikeQuestionResult,
  parseQuestionInput,
  parseQuestionResult,
  QUESTION_TOOL,
  type QuestionSource,
} from "./question.ts";
import {
  locateTranscript,
  markBoundaries,
  readTranscriptText,
  type SegmentStore,
  type StitchScope,
  stitchOrphans,
  transcriptState,
} from "./stitch.ts";
import { type ConversationReader, flatItems, type MappedMessage } from "./types.ts";

export { type ConversationReader, flatItems, type MappedMessage };

export interface MapOptions {
  /** Set when mapping a subagent trace: every item carries it, user text is `agent`. */
  agentId?: string | null;
  /**
   * Absolute index of the first message (for messages without a uuid, whose item ids fall back
   * to `noid-<index>`).
   */
  baseIndex?: number;
  /** Agent ids of subagent traces by their parent `tool_use` id (from `listSubagents`). */
  subagentsByToolUse?: ReadonlyMap<string, string>;
  /**
   * What the hub itself sent to this session (AD-46): message uuids and hex SHA-256 of the
   * full texts. A matching top-level user text gets `origin: hub`.
   */
  hubOrigin?: HubOrigin;
  /** FB-62: reads a hub-sent `<hub-attachments>` block into `attachments` (hub origin only). */
  attachments?: AttachmentOptions;
  /**
   * FB-85: `AskUserQuestion` calls seen in earlier reads of this session (by `tool_use` id), so a
   * result in a later, partial read still maps to its question. Read, and filled with this read's.
   */
  questionCalls?: Map<string, QuestionSource[]>;
  /** FB-85: where the user answered the question of a call (`hub` or `elsewhere`), when known. */
  answeredAt?: (toolUseId: string) => "hub" | "elsewhere" | null;
}

export interface HubOrigin {
  uuids: ReadonlySet<string>;
  hashes: ReadonlySet<string>;
}

type Json = Record<string, unknown>;

const INTERRUPTED_PREFIX = "[Request interrupted by user";
const SUBAGENT_TOOLS: ReadonlySet<string> = new Set(["Agent", "Task"]);
const PATH_KEYS = ["file_path", "path", "notebook_path"] as const;
const AGENT_ID_IN_RESULT = /\bagentId:\s*([A-Za-z0-9_-]{1,128})/;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** `text` cut to `maxBytes` of UTF-8 at a character boundary. */
export function cutUtf8(text: string, maxBytes: number): { text: string; cut: boolean } {
  if (text.length <= maxBytes / 3 || Buffer.byteLength(text, "utf8") <= maxBytes) {
    return { text, cut: false };
  }
  const bytes = Buffer.from(text, "utf8");
  let end = maxBytes;
  // Back off continuation bytes (10xxxxxx) so a multi-byte character is never split.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: bytes.subarray(0, end).toString("utf8"), cut: true };
}

/** A message timestamp as the contract's `Time` (ms, UTC), else null. */
export function toItemTime(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Text of a tool result's `content`: strings and text blocks, media as markers. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!isObject(block)) continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "image") parts.push("[image]");
    else if (block.type === "document") parts.push("[document]");
  }
  return parts.join("\n");
}

function inputPreview(input: unknown): string {
  try {
    return JSON.stringify(input ?? {}) ?? "{}";
  } catch {
    return "{}";
  }
}

function filePathsOf(input: unknown): string[] {
  if (!isObject(input)) return [];
  const paths: string[] = [];
  for (const key of PATH_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.length > 0 && value.length <= 4096) paths.push(value);
  }
  return paths;
}

interface ResultInfo {
  isError: boolean;
  agentId: string | null;
}

/** Every `tool_result` of the read, by `tool_use_id`: error flag and a named `agentId`. */
function collectResults(messages: readonly unknown[]): Map<string, ResultInfo> {
  const results = new Map<string, ResultInfo>();
  for (const message of messages) {
    if (!isObject(message) || message.type !== "user" || !isObject(message.message)) continue;
    const content = message.message.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!isObject(block) || block.type !== "tool_result") continue;
      const id = str(block.tool_use_id);
      if (id === null) continue;
      const match = AGENT_ID_IN_RESULT.exec(resultText(block.content));
      results.set(id, { isError: block.is_error === true, agentId: match?.[1] ?? null });
    }
  }
  return results;
}

/** FB-85: the `AskUserQuestion` calls of the read, by `tool_use` id. */
function collectQuestionCalls(
  messages: readonly unknown[],
  into: Map<string, QuestionSource[]>,
): void {
  for (const message of messages) {
    if (!isObject(message) || message.type !== "assistant" || !isObject(message.message)) continue;
    const content = message.message.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!isObject(block) || block.type !== "tool_use" || block.name !== QUESTION_TOOL) continue;
      const id = str(block.id);
      const parsed = parseQuestionInput(block.input);
      if (id !== null && parsed !== null) into.set(id, parsed.sources);
    }
  }
}

/** What the mapping knows about questions while it maps a read (FB-85). */
interface QuestionCtx {
  calls: ReadonlyMap<string, readonly QuestionSource[]>;
  answeredAt?: (toolUseId: string) => "hub" | "elsewhere" | null;
}

function questionResult(base: Base, block: Json, ctx: QuestionCtx): ConversationItem | null {
  const toolUseId = str(block.tool_use_id) ?? "";
  const sources = ctx.calls.get(toolUseId) ?? null;
  const result = resultText(block.content);
  const isError = block.is_error === true;
  if (sources === null && (isError || !looksLikeQuestionResult(result))) return null;
  const parsed = parseQuestionResult(result, isError, sources);
  const { state, answers, note, mode } = parsed;
  let answeredAt: "hub" | "elsewhere" | null = null;
  try {
    answeredAt = ctx.answeredAt?.(toolUseId) ?? null;
  } catch {
    answeredAt = null;
  }
  return {
    ...base,
    kind: "question",
    cut: parsed.cut,
    question: {
      toolUseId,
      state,
      questions: [],
      answers,
      answeredAt,
      ...(note !== undefined ? { note } : {}),
      ...(mode !== undefined ? { mode } : {}),
    },
  };
}

interface Base {
  itemId: string;
  at: string | null;
  agentId: string | null;
  parentToolUseId: string | null;
}

function textItem(
  base: Base,
  kind: "user_text" | "assistant_text" | "system_notice",
  text: string,
  extra: Partial<ConversationItem> = {},
): ConversationItem {
  const cut = cutUtf8(text, CONVERSATION_LIMITS.textBytes);
  return { ...base, kind, cut: cut.cut, ...extra, text: cut.text };
}

function unrecognized(base: Base, type: string, subtype: string | null): ConversationItem {
  return { ...base, kind: "unrecognized", cut: false, raw: { type, subtype } };
}

/** The origin of a user text, given the text (null for a block without one). */
type OriginOf = (text: string | null) => "agent" | "elsewhere" | "hub";

/** What the record and its text say about one user text block. */
interface Who {
  originOf: OriginOf;
  marks: RecordMarks;
}

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function mapUserBlock(
  base: Base,
  block: unknown,
  who: Who,
  questions: QuestionCtx,
): ConversationItem {
  const { originOf } = who;
  if (typeof block === "string") return userText(base, block, originOf(block), who.marks);
  if (!isObject(block)) return unrecognized(base, "user", null);
  switch (block.type) {
    case "text":
      return userText(base, str(block.text) ?? "", originOf(str(block.text) ?? ""), who.marks);
    case "tool_result": {
      const asked = questionResult(base, block, questions);
      if (asked !== null) return asked;
      const summary = cutUtf8(resultText(block.content), CONVERSATION_LIMITS.summaryBytes);
      return {
        ...base,
        kind: "tool_result",
        cut: summary.cut,
        result: {
          toolUseId: str(block.tool_use_id) ?? "",
          isError: block.is_error === true,
          summary: summary.text,
        },
      };
    }
    case "image":
    case "document": {
      const origin = originOf(null);
      return {
        ...base,
        kind: "user_text",
        cut: false,
        origin,
        author: authorOf(null, origin, who.marks, false),
        text: `[${block.type}]`,
      };
    }
    default:
      return unrecognized(base, "user", str(block.type));
  }
}

function userText(
  base: Base,
  text: string,
  origin: "agent" | "elsewhere" | "hub",
  marks: RecordMarks,
): ConversationItem {
  if (text.startsWith(INTERRUPTED_PREFIX)) {
    return textItem(base, "system_notice", text, { notice: { subtype: "interrupted" } });
  }
  // FB-87: a status ask the hub sent is marked, so the hub's own view can leave it out.
  const statusAsk = origin === "hub" && isStatusAsk(text);
  return textItem(base, "user_text", text, {
    origin,
    author: authorOf(text, origin, marks, statusAsk),
    ...(statusAsk ? { statusAsk } : {}),
  });
}

function mapAssistantBlock(
  base: Base,
  block: unknown,
  thinkingDisplay: string | null,
  results: ReadonlyMap<string, ResultInfo>,
  subagentsByToolUse: ReadonlyMap<string, string> | undefined,
): ConversationItem {
  if (typeof block === "string") return textItem(base, "assistant_text", block);
  if (!isObject(block)) return unrecognized(base, "assistant", null);
  switch (block.type) {
    case "text":
      return textItem(base, "assistant_text", str(block.text) ?? "");
    case "thinking": {
      const note = str(block.thinking);
      // FB-63: the SDK's message objects do not carry `thinkingDisplay` (only the raw row does),
      // so an absent value counts as `updates`; an explicit other mode (summarized, ...) stays
      // a marker.
      if (note !== null && note.trim() !== "" && (thinkingDisplay ?? "updates") === "updates") {
        return textItem(base, "assistant_text", note, { update: true });
      }
      return {
        ...base,
        kind: "thinking",
        cut: false,
        thinking: { redacted: false, chars: str(block.thinking)?.length ?? 0 },
      };
    }
    case "redacted_thinking":
      return { ...base, kind: "thinking", cut: false, thinking: { redacted: true, chars: 0 } };
    case "tool_use": {
      const toolUseId = str(block.id) ?? "";
      const name = str(block.name) ?? "";
      const input = block.input;
      if (SUBAGENT_TOOLS.has(name)) {
        const result = results.get(toolUseId);
        const params = isObject(input) ? input : {};
        return {
          ...base,
          kind: "subagent_link",
          cut: false,
          subagent: {
            toolUseId,
            agentId: result?.agentId ?? subagentsByToolUse?.get(toolUseId) ?? null,
            agentType: str(params.subagent_type),
            description: str(params.description),
            status: result === undefined ? "running" : result.isError ? "failed" : "done",
          },
        };
      }
      if (name === QUESTION_TOOL) {
        const parsed = parseQuestionInput(input);
        if (parsed !== null) {
          return {
            ...base,
            kind: "question",
            cut: parsed.cut,
            question: { toolUseId, state: "waiting", questions: parsed.questions, answers: [] },
          };
        }
      }
      const preview = cutUtf8(inputPreview(input), CONVERSATION_LIMITS.previewBytes);
      return {
        ...base,
        kind: "tool_call",
        cut: preview.cut,
        tool: { toolUseId, name, inputPreview: preview.text, filePaths: filePathsOf(input) },
      };
    }
    default:
      return unrecognized(base, "assistant", str(block.type));
  }
}

/** FB-72: the running model and effort while a list is mapped (for a switch's `from`). */
interface SettingState {
  model: string | null;
  effort: string | null;
}

const CAVEAT_TAG = "<local-command-caveat>";
const COMMAND_NAME = /<command-name>\s*\/(model|effort)\s*<\/command-name>/;
const EFFORT_TEXT = /Set effort level to\s+(\w+)/;

/** The text of a user message's content (a string or its text blocks), "" for anything else. */
function plainUserText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (isObject(block) && block.type === "text" ? (str(block.text) ?? "") : ""))
    .join("");
}

/**
 * FB-72: reads one `/model` or `/effort` local-command row. `hide`: the caveat and the command
 * row (the switch shows once, from the output row); `change`: the output row's switch.
 */
function settingRow(
  type: "user" | "system",
  source: Json,
  text: string,
): { hide: true } | { change: { axis: "model" | "effort"; to: string | null } } | null {
  if (type === "system") {
    const run = isObject(source.commandRun) ? source.commandRun : null;
    if (
      source.subtype !== "local_command" ||
      (run?.command !== "model" && run?.command !== "effort")
    ) {
      return null;
    }
    const output = str(source.content) ?? "";
    return run.command === "model"
      ? { change: { axis: "model", to: parseSetModelText(output) } }
      : { change: { axis: "effort", to: EFFORT_TEXT.exec(output)?.[1] ?? null } };
  }
  if (text.includes(CAVEAT_TAG)) return { hide: true };
  const command = COMMAND_NAME.exec(text)?.[1];
  if (command !== undefined) return { hide: true };
  if (!text.includes("<local-command-stdout>")) return null;
  const model = text.includes("Set model to") ? parseSetModelText(text) : null;
  if (model !== null) return { change: { axis: "model", to: model } };
  const effort = EFFORT_TEXT.exec(text)?.[1];
  return effort !== undefined ? { change: { axis: "effort", to: effort } } : null;
}

function mapOne(
  message: unknown,
  index: number,
  results: ReadonlyMap<string, ResultInfo>,
  options: MapOptions,
  settings: SettingState,
  questions: QuestionCtx,
): MappedMessage {
  const source = isObject(message) ? message : {};
  const uuid = str(source.uuid) ?? `noid-${(options.baseIndex ?? 0) + index}`;
  const agentId = options.agentId ?? null;
  const parentToolUseId = str(source.parent_tool_use_id);
  const at = toItemTime(source.timestamp);
  const base = (blockIndex: number): Base => ({
    itemId: `${uuid}:${blockIndex}`,
    at,
    agentId,
    parentToolUseId,
  });
  const type = str(source.type);
  const body = isObject(source.message) ? source.message : null;

  // FB-72: the model of an assistant message is the running model; a switch row is one item.
  if (type === "assistant" && body) {
    const model = str(body.model);
    if (model !== null && model !== "" && model !== "<synthetic>") settings.model = model;
  }
  if (
    (type === "user" || type === "system") &&
    agentId === null &&
    parentToolUseId === null &&
    (type === "system" || body !== null)
  ) {
    const found = settingRow(type, source, type === "user" ? plainUserText(body?.content) : "");
    if (found !== null && "hide" in found) return { uuid, blocks: 1, items: [] };
    if (found !== null) {
      const { axis, to } = found.change;
      const from = axis === "model" ? settings.model : settings.effort;
      if (axis === "model" && to !== null) settings.model = to;
      if (axis === "effort") settings.effort = to;
      const item: ConversationItem = {
        ...base(0),
        kind: "setting_change",
        cut: false,
        setting: { axis, from, to, source: "elsewhere", deviceId: null },
      };
      return { uuid, blocks: 1, items: [item] };
    }
  }

  if (type === "system") {
    const subtype = str(source.subtype) ?? "system";
    const text = str(source.content) ?? (body ? str(body.content) : null);
    const item: ConversationItem =
      text === null
        ? { ...base(0), kind: "system_notice", cut: false, notice: { subtype } }
        : textItem(base(0), "system_notice", text, { notice: { subtype } });
    return { uuid, blocks: 1, items: [item] };
  }
  if ((type === "user" || type === "assistant") && body) {
    const content = body.content;
    const blocks: unknown[] =
      typeof content === "string" ? [content] : Array.isArray(content) ? content : [];
    if (typeof content !== "string" && !Array.isArray(content)) {
      return { uuid, blocks: 1, items: [unrecognized(base(0), type, null)] };
    }
    const topLevel = parentToolUseId === null && agentId === null;
    const hub = options.hubOrigin;
    const originOf: OriginOf = (text) => {
      if (!topLevel) return "agent";
      if (hub && (hub.uuids.has(uuid) || (text !== null && hub.hashes.has(sha256Hex(text))))) {
        return "hub";
      }
      return "elsewhere";
    };
    const who: Who = { originOf, marks: recordMarks(source) };
    const items =
      type === "user"
        ? blocks.map((block, i) => mapUserBlock(base(i), block, who, questions))
        : blocks.map((block, i) =>
            mapAssistantBlock(
              base(i),
              block,
              str(source.thinkingDisplay),
              results,
              options.subagentsByToolUse,
            ),
          );
    // FB-3: the record's own marker (`origin.kind: "peer"`, which `getSessionMessages` returns
    // although its type does not declare it) says another agent wrote the text.
    const peer = type === "user" && isObject(source.origin) && source.origin.kind === "peer";
    const marked = peer
      ? items.map((item) => (item.kind === "user_text" ? { ...item, peer: true } : item))
      : items;
    return {
      uuid,
      blocks: blocks.length,
      items:
        type === "user" && topLevel && options.attachments
          ? foldAttachments(marked, options.attachments)
          : marked,
    };
  }
  return {
    uuid,
    blocks: 1,
    items: [unrecognized(base(0), type ?? "unknown", str(source.subtype))],
  };
}

/**
 * Maps SDK `SessionMessage`s (as `unknown`: the shape is checked here) to items, per message.
 * Pure: a subagent link's status and `agentId` come from `tool_result`s in the same list, and
 * from `subagentsByToolUse` when given.
 */
export function mapMessages(
  messages: readonly unknown[],
  options: MapOptions = {},
): MappedMessage[] {
  const results = collectResults(messages);
  const settings: SettingState = { model: null, effort: null };
  const calls = new Map(options.questionCalls ?? []);
  collectQuestionCalls(messages, calls);
  if (options.questionCalls) {
    for (const [id, sources] of calls) options.questionCalls.set(id, sources);
  }
  const questions: QuestionCtx = {
    calls,
    ...(options.answeredAt ? { answeredAt: options.answeredAt } : {}),
  };
  return messages.map((message, index) =>
    mapOne(message, index, results, options, settings, questions),
  );
}

/** `subagent_link` items whose `agentId` is still unknown. */
function unresolvedLinks(mapped: readonly MappedMessage[]): boolean {
  return mapped.some((message) =>
    message.items.some((item) => item.kind === "subagent_link" && item.subagent?.agentId === null),
  );
}

/** The SDK calls this adapter needs; every option object carries `dir`. */
export interface ConversationSdk {
  getSessionMessages(
    sessionId: string,
    options: {
      dir: string;
      includeSystemMessages: boolean;
      offset?: number;
      /** FB-52: an earlier segment of a broken chain, read from memory instead of the file. */
      sessionStore?: SegmentStore;
    },
  ): Promise<readonly unknown[]>;
  listSubagents(sessionId: string, options: { dir: string }): Promise<readonly string[]>;
  getSubagentMessages(
    sessionId: string,
    agentId: string,
    options: { dir: string; limit?: number },
  ): Promise<readonly unknown[]>;
}

/** Counts the `{type, subtype}` of unrecognized items for doctor's census (names only). */
export class UnrecognizedCensus {
  private readonly counts = new Map<
    string,
    { type: string; subtype: string | null; count: number }
  >();

  add(type: string, subtype: string | null): void {
    const t = type.slice(0, 64);
    const st = subtype === null ? null : subtype.slice(0, 64);
    const key = `${t}\u0000${st ?? ""}`;
    const known = this.counts.get(key);
    if (known) known.count += 1;
    else if (this.counts.size < 32) this.counts.set(key, { type: t, subtype: st, count: 1 });
  }

  toJSON(): Array<{ type: string; subtype: string | null; count: number }> {
    return [...this.counts.values()].map((entry) => ({ ...entry }));
  }
}

export interface ConversationReaderOptions {
  /** The uploads root, so entries of a purged row still read as expired chips. */
  uploadsRoot?: string;
  /** Called once per unrecognized item of a read (doctor's `conversation.census`). */
  onUnrecognized?: (type: string, subtype: string | null) => void;
  /** Claude Code's transcript root (FB-52 orphan check); default `~/.claude/projects`. */
  transcriptRoot?: string;
}

/** FB-94: the hub's records of a session as what the mapping asks them (AD-46, FB-62, FB-85). */
export function hubMarks(
  sessionId: string,
  hub: HubRecords,
  uploadsRoot?: string,
): Pick<MapOptions, "hubOrigin" | "answeredAt" | "attachments"> {
  return {
    hubOrigin: { uuids: new Set(hub.messages.ids), hashes: new Set(hub.messages.hashes) },
    answeredAt: (toolUseId) =>
      Object.hasOwn(hub.answers, toolUseId) ? (hub.answers[toolUseId] ?? null) : null,
    attachments: {
      sessionId,
      ...(uploadsRoot ? { root: uploadsRoot } : {}),
      uploads: (id) => {
        const file = Object.hasOwn(hub.uploads, id) ? hub.uploads[id] : undefined;
        return file ? { ...file, expiresAt: Date.parse(file.expiresAt) } : null;
      },
    },
  };
}

/** FB-85: sessions whose question calls are remembered, and calls per session. */
const QUESTION_MEMORY_SESSIONS = 64;
const QUESTION_MEMORY_CALLS = 64;

/** Loads the SDK on first use (one shared import). */
function lazySdk(): ConversationSdk {
  let loaded: Promise<ConversationSdk> | null = null;
  const load = (): Promise<ConversationSdk> => {
    loaded ??= import("@anthropic-ai/claude-agent-sdk").then(
      (sdk) =>
        ({
          getSessionMessages: sdk.getSessionMessages,
          listSubagents: sdk.listSubagents,
          getSubagentMessages: sdk.getSubagentMessages,
        }) as unknown as ConversationSdk,
    );
    return loaded.catch((error: unknown) => {
      loaded = null;
      throw error;
    });
  };
  return {
    getSessionMessages: async (sessionId, options) =>
      (await load()).getSessionMessages(sessionId, options),
    listSubagents: async (sessionId, options) => (await load()).listSubagents(sessionId, options),
    getSubagentMessages: async (sessionId, agentId, options) =>
      (await load()).getSubagentMessages(sessionId, agentId, options),
  };
}

function checkDir(dir: string): void {
  if (typeof dir !== "string" || dir.length === 0 || !isAbsolute(dir)) {
    throw new TypeError("conversation reads need an absolute dir");
  }
}

/**
 * The SDK-backed reader. `getSessionMessages` always runs with `includeSystemMessages: true`.
 * A chain the SDK cuts at a parent missing from the file (FB-52) is stitched back together with
 * a `system_notice {reply_not_saved}` at each join (see `stitch.ts`); while a session is known
 * to be stitched, every read takes the whole list and applies `offset` to the stitched list.
 * A `subagent_link` whose result did not name its agent is matched to a trace by the trace's
 * first message's `parent_tool_use_id`, only when such a link is in the read.
 */
export function createSdkConversationReader(
  sdk: ConversationSdk = lazySdk(),
  readerOptions: ConversationReaderOptions = {},
): ConversationReader {
  function census(mapped: MappedMessage[]): MappedMessage[] {
    if (readerOptions.onUnrecognized) {
      for (const message of mapped) {
        for (const item of message.items) {
          if (item.kind === "unrecognized") {
            readerOptions.onUnrecognized(item.raw?.type ?? "unknown", item.raw?.subtype ?? null);
          }
        }
      }
    }
    return mapped;
  }

  async function subagentsByToolUse(sessionId: string, dir: string): Promise<Map<string, string>> {
    const byToolUse = new Map<string, string>();
    for (const agentId of await sdk.listSubagents(sessionId, { dir })) {
      const [first] = await sdk.getSubagentMessages(sessionId, agentId, { dir, limit: 1 });
      const parent = isObject(first) ? str(first.parent_tool_use_id) : null;
      if (parent !== null && !byToolUse.has(parent)) byToolUse.set(parent, agentId);
    }
    return byToolUse;
  }

  /** FB-85: a result in a partial read still finds its call (memory only, bounded). */
  const questionMemory = new Map<string, Map<string, QuestionSource[]>>();
  function questionCallsOf(sessionId: string): Map<string, QuestionSource[]> {
    let calls = questionMemory.get(sessionId);
    if (calls === undefined) {
      if (questionMemory.size >= QUESTION_MEMORY_SESSIONS) {
        const oldest = questionMemory.keys().next().value;
        if (oldest !== undefined) questionMemory.delete(oldest);
      }
      calls = new Map();
      questionMemory.set(sessionId, calls);
    } else if (calls.size > QUESTION_MEMORY_CALLS) {
      for (const id of [...calls.keys()].slice(0, calls.size - QUESTION_MEMORY_CALLS)) {
        calls.delete(id);
      }
    }
    return calls;
  }
  const transcriptRoot = readerOptions.transcriptRoot ?? defaultTranscriptRoot();
  /** Sessions whose last whole read was stitched (bounded). */
  const stitched = new Set<string>();

  async function readMessages(
    sessionId: string,
    dir: string,
    offset: number,
    scope: StitchScope,
  ): Promise<{ messages: readonly unknown[]; earlier: boolean; missing: boolean }> {
    const whole = offset === 0 || stitched.has(sessionId);
    const raw = await sdk.getSessionMessages(sessionId, {
      dir,
      includeSystemMessages: true,
      ...(!whole && offset > 0 ? { offset } : {}),
    });
    if (!whole) return { messages: raw, earlier: false, missing: false };
    const text = await readTranscriptText(locateTranscript(transcriptRoot, sessionId, dir));
    const report: { lost?: boolean } = {};
    const joined = await stitchOrphans(
      raw,
      text,
      (sessionStore: SegmentStore) =>
        sdk.getSessionMessages(sessionId, { dir, includeSystemMessages: true, sessionStore }),
      scope,
      report,
    );
    if (joined !== raw) {
      if (stitched.size >= 256) stitched.clear();
      stitched.add(sessionId);
    } else {
      stitched.delete(sessionId);
    }
    const marked = markBoundaries(joined, text);
    const { messages, earlier } = marked;
    return {
      messages: offset > 0 ? messages.slice(offset) : messages,
      earlier,
      missing: marked.missing || report.lost === true,
    };
  }

  return {
    async read(sessionId, dir, options = {}) {
      checkDir(dir);
      const offset = options.offset ?? 0;
      const { messages, earlier, missing } = await readMessages(
        sessionId,
        dir,
        offset,
        options.scope ?? "recent",
      );
      const base: MapOptions = {
        baseIndex: offset,
        questionCalls: questionCallsOf(sessionId),
        ...(options.hub ? hubMarks(sessionId, options.hub, readerOptions.uploadsRoot) : {}),
      };
      let mapped = mapMessages(messages, base);
      if (unresolvedLinks(mapped)) {
        mapped = mapMessages(messages, {
          ...base,
          subagentsByToolUse: await subagentsByToolUse(sessionId, dir),
        });
      }
      const head = mapped[0];
      if (earlier && offset === 0 && head !== undefined && options.scope !== "all")
        head.earlier = true;
      if (missing && offset === 0 && head !== undefined) head.missing = true;
      return census(mapped);
    },
    async transcript(sessionId, dir) {
      checkDir(dir);
      return transcriptState(transcriptRoot, sessionId, dir);
    },
    async listSubagents(sessionId, dir) {
      checkDir(dir);
      return [...(await sdk.listSubagents(sessionId, { dir }))];
    },
    async readSubagent(sessionId, agentId, dir) {
      checkDir(dir);
      const messages = await sdk.getSubagentMessages(sessionId, agentId, { dir });
      return census(mapMessages(messages, { agentId }));
    },
  };
}
