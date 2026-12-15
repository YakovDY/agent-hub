/**
 * Conversation reads (R1, AD-38), shared by the two GET routes and the conversation hub:
 * locate a session, read its transcript through the adapter, and page the items by itemId.
 *
 * Locate: a roster record whose project is still registered gives `dir` = its `cwd` and
 * `live`; otherwise the project histories of the registered projects (`ProjectHistory.locate`,
 * 30 s cache) give `dir` and `live: false`. Anything else is `session_not_found`, without an
 * SDK read of the transcript. Every read is scoped to the one session id (C5).
 *
 * Absence is ambiguous: the SDK answers `[]` both for an empty and for a missing transcript.
 * `[]` for a live session is an empty page; for a not-live one it is `transcript_unavailable`.
 *
 * Paging: the newest `limit` items before the `before` cursor's item (`olderCursor` =
 * base64url JSON `{b: itemId}` of the page's first item; `headItemId` on the newest page
 * only). Nothing read here is stored or logged: logs carry ids, counts and durations.
 */
import {
  COMPACTION_SUMMARY_PREFIX,
  CONVERSATION_OUTLINE_LIMITS,
  CONVERSATION_PAGE_LIMIT,
  type ConversationItem,
  type ConversationOutline,
  type ConversationOutlineEntry,
  type ConversationPage,
  injectedTag,
} from "@agent-hub/contract";
import { CLAUDE_PROVIDER } from "@agent-hub/contract/provider";
import type { Logger } from "../log.ts";
import type { SessionRecord } from "../store/sessions.ts";
import { type HistoryProject, HistoryUnavailable, type ProjectHistory } from "./history.ts";
import { mergeSettingItems } from "./session-settings.ts";
import { type ConversationReader, flatItems, type MappedMessage } from "./transcript.ts";

/** Unknown session, or one outside every registered root: 404 `session_not_found`. */
export class SessionNotFound extends Error {
  constructor() {
    super("session not found");
    this.name = "SessionNotFound";
  }
}

/** The SDK read failed, or a not-live session has no transcript: 503. */
export class TranscriptUnavailable extends Error {
  constructor() {
    super("transcript unavailable");
    this.name = "TranscriptUnavailable";
  }
}

/** `agentId` is not among the session's subagent traces: 404 `subagent_not_found`. */
export class SubagentNotFound extends Error {
  constructor() {
    super("subagent not found");
    this.name = "SubagentNotFound";
  }
}

/** A `before` cursor that `olderCursor` never produced, or whose item is gone: 400. */
export class BadConversationCursor extends Error {
  constructor() {
    super("bad cursor");
    this.name = "BadConversationCursor";
  }
}

/** Claude Code session ids and agent ids: plain tokens only (never a path). */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function isPlainId(value: string): boolean {
  return ID_PATTERN.test(value);
}

export function encodeItemCursor(itemId: string): string {
  return Buffer.from(JSON.stringify({ b: itemId }), "utf8").toString("base64url");
}

/** The cursor's itemId; throws `BadConversationCursor` for anything else. */
export function decodeItemCursor(cursor: string): string {
  if (!/^[A-Za-z0-9_-]{1,1024}$/.test(cursor)) throw new BadConversationCursor();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new BadConversationCursor();
  }
  const b = (parsed as { b?: unknown } | null)?.b;
  if (typeof b !== "string" || b === "") throw new BadConversationCursor();
  return b;
}

/** Where a session's transcript is read from. */
export interface LocatedSession {
  sessionId: string;
  projectId: string;
  /** The SDK `dir`: the session's own `cwd` under a registered root. */
  dir: string;
  live: boolean;
}

export interface ConversationServiceOptions {
  reader: ConversationReader;
  /** The roster's record of a session, if it knows it. */
  session: (sessionId: string) => SessionRecord | undefined;
  /** The registered project of that id, or null. */
  project: (projectId: string) => HistoryProject | null;
  /** Every registered project. */
  projects: () => HistoryProject[];
  history: ProjectHistory;
  /**
   * FB-72: the hub's own records of a session's setting switches, as items merged into the
   * transcript's by time (an effort switch writes nothing to the transcript).
   */
  settingItems?: (sessionId: string) => ConversationItem[];
  log?: Logger;
  /** Monotonic ms for read durations (tests inject one). */
  monotonic?: () => number;
}

export interface PageRequest {
  /** `olderCursor` of a previous page; null = the newest page. */
  before: string | null;
  limit: number;
}

/** Pages `items` (chronological) by the itemId cursor. */
export function pageItems(
  items: readonly ConversationPage["items"][number][],
  request: PageRequest,
): Pick<ConversationPage, "items" | "olderCursor" | "headItemId" | "truncated"> {
  let end = items.length;
  if (request.before !== null) {
    const itemId = decodeItemCursor(request.before);
    end = items.findIndex((item) => item.itemId === itemId);
    if (end < 0) throw new BadConversationCursor();
  }
  const limit = Math.min(
    CONVERSATION_PAGE_LIMIT.max,
    Math.max(CONVERSATION_PAGE_LIMIT.min, request.limit),
  );
  const start = Math.max(0, end - limit);
  const page = items.slice(start, end);
  const first = page[0];
  return {
    items: page,
    olderCursor: start > 0 && first ? encodeItemCursor(first.itemId) : null,
    headItemId: request.before === null ? (items.at(-1)?.itemId ?? null) : null,
    truncated: page.some((item) => item.cut),
  };
}

/** True for what the user typed or the agent said to the user, in the main transcript. */
export function isOutlineItem(item: ConversationItem): boolean {
  if (item.agentId !== null || item.parentToolUseId !== null) return false;
  if (item.kind === "assistant_text") return typeof item.text === "string" && item.update !== true;
  if (item.kind !== "user_text" || typeof item.text !== "string") return false;
  if (item.origin === "agent") return false;
  const text = item.text.trimStart();
  if (text === "[image]" || text === "[document]") return false;
  return injectedTag(text) === null && !text.startsWith(COMPACTION_SUMMARY_PREFIX);
}

function clip(text: string): string {
  const chars = Array.from(text);
  return chars.length <= CONVERSATION_OUTLINE_LIMITS.textChars
    ? text
    : `${chars.slice(0, CONVERSATION_OUTLINE_LIMITS.textChars - 1).join("")}…`;
}

/** The first non-empty line, clipped. */
function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  return clip(line.trim());
}

/**
 * A snippet of at most 160 characters (ellipses included, cut at code points) around the first
 * hit of `needle` (lowercase), whitespace collapsed.
 */
function snippet(text: string, needle: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  if (chars.length <= CONVERSATION_OUTLINE_LIMITS.textChars) return flat;
  const window = CONVERSATION_OUTLINE_LIMITS.textChars - 2;
  const at = flat.toLowerCase().indexOf(needle.replace(/\s+/g, " "));
  const hit = at < 0 ? 0 : Array.from(flat.slice(0, at)).length;
  const length = Math.min(Array.from(needle).length, window);
  let start = Math.max(0, hit - Math.floor((window - length) / 2));
  let end = start + window;
  if (end > chars.length) {
    end = chars.length;
    start = Math.max(0, end - window);
  }
  return `${start > 0 ? "…" : ""}${chars.slice(start, end).join("")}${end < chars.length ? "…" : ""}`;
}

/**
 * The outline of a transcript (pure): without `query` the latest 1000 user messages in order
 * (text = first line); with it the matches (case-insensitive) newest first, at most 200
 * (text = a snippet around the first hit). `query` is already trimmed and length-checked.
 */
export function outlineItems(
  items: readonly ConversationItem[],
  sessionId: string,
  query: string | null,
): ConversationOutline {
  const entry = (item: ConversationItem, text: string): ConversationOutlineEntry => ({
    itemId: item.itemId,
    kind: item.kind === "assistant_text" ? "assistant_text" : "user_text",
    at: item.at,
    text,
  });
  if (query === null) {
    const users = items.filter((item) => item.kind === "user_text" && isOutlineItem(item));
    const limit = CONVERSATION_OUTLINE_LIMITS.userEntries;
    return {
      sessionId,
      entries: users.slice(-limit).map((item) => entry(item, firstLine(item.text ?? ""))),
      more: users.length > limit,
    };
  }
  const needle = query.toLowerCase();
  const entries: ConversationOutlineEntry[] = [];
  let more = false;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (!item || !isOutlineItem(item)) continue;
    const text = item.text ?? "";
    const hit = text.toLowerCase().indexOf(needle);
    if (hit < 0) continue;
    if (entries.length >= CONVERSATION_OUTLINE_LIMITS.matchEntries) {
      more = true;
      break;
    }
    entries.push(entry(item, snippet(text, needle)));
  }
  return { sessionId, entries, more };
}

export class ConversationService {
  private readonly options: ConversationServiceOptions;

  constructor(options: ConversationServiceOptions) {
    this.options = options;
  }

  /**
   * The session's `dir` and liveness. Throws `SessionNotFound` (unknown, malformed id, or
   * outside every registered root) and `TranscriptUnavailable` (history list unreadable).
   */
  async locate(sessionId: string): Promise<LocatedSession> {
    const record = this.options.session(sessionId);
    // FB-15: a configured provider's sessions have no conversation (yet).
    if (record && record.provider !== CLAUDE_PROVIDER) throw new TranscriptUnavailable();
    if (!isPlainId(sessionId)) throw new SessionNotFound();
    if (record && this.options.project(record.projectId) !== null) {
      return { sessionId, projectId: record.projectId, dir: record.cwd, live: record.live };
    }
    let found: { projectId: string; dir: string } | null;
    try {
      found = await this.options.history.locate(sessionId, this.options.projects());
    } catch (error) {
      if (error instanceof HistoryUnavailable) throw new TranscriptUnavailable();
      throw error;
    }
    if (found === null) throw new SessionNotFound();
    return { sessionId, projectId: found.projectId, dir: found.dir, live: false };
  }

  /** Every message of the session, mapped; `TranscriptUnavailable` when the SDK throws. */
  async readAll(located: LocatedSession): Promise<MappedMessage[]> {
    return this.timed(located.sessionId, null, () =>
      this.options.reader.read(located.sessionId, located.dir),
    );
  }

  /** One page of the session's conversation. */
  async page(sessionId: string, request: PageRequest): Promise<ConversationPage> {
    const located = await this.locate(sessionId);
    const mapped = await this.readAll(located);
    if (mapped.length === 0 && !located.live) throw new TranscriptUnavailable();
    const paged = pageItems(this.itemsOf(sessionId, mapped), request);
    return {
      sessionId,
      agentId: null,
      live: located.live,
      ...paged,
      // The live stream follows the transcript only: its head is the transcript's last item, so
      // a hub record at the end (FB-72) is never the `after` the stream cannot find.
      headItemId: request.before === null ? (flatItems(mapped).at(-1)?.itemId ?? null) : null,
    };
  }

  /** The transcript's items with the hub's own setting records merged in (FB-72). */
  private itemsOf(sessionId: string, mapped: readonly MappedMessage[]): ConversationItem[] {
    const items = flatItems(mapped);
    const extra = this.options.settingItems?.(sessionId) ?? [];
    return extra.length === 0 ? items : mergeSettingItems(items, extra);
  }

  /** The outline (or the matches of `query`) over the whole transcript; nothing is kept. */
  async outline(sessionId: string, query: string | null): Promise<ConversationOutline> {
    const located = await this.locate(sessionId);
    const mapped = await this.readAll(located);
    if (mapped.length === 0 && !located.live) throw new TranscriptUnavailable();
    return outlineItems(this.itemsOf(sessionId, mapped), sessionId, query);
  }

  /** One page of a subagent's trace (read on request only, not streamed). */
  async subagentPage(
    sessionId: string,
    agentId: string,
    request: PageRequest,
  ): Promise<ConversationPage> {
    const located = await this.locate(sessionId);
    if (!isPlainId(agentId)) throw new SubagentNotFound();
    const { reader } = this.options;
    let agents: string[];
    try {
      agents = await reader.listSubagents(sessionId, located.dir);
    } catch (error) {
      this.logFailure(sessionId, agentId, error);
      throw new TranscriptUnavailable();
    }
    if (!agents.includes(agentId)) throw new SubagentNotFound();
    const mapped = await this.timed(sessionId, agentId, () =>
      reader.readSubagent(sessionId, agentId, located.dir),
    );
    return {
      sessionId,
      agentId,
      live: located.live,
      ...pageItems(flatItems(mapped), request),
    };
  }

  private async timed(
    sessionId: string,
    agentId: string | null,
    read: () => Promise<MappedMessage[]>,
  ): Promise<MappedMessage[]> {
    const clock = this.options.monotonic ?? performance.now.bind(performance);
    const started = clock();
    let mapped: MappedMessage[];
    try {
      mapped = await read();
    } catch (error) {
      this.logFailure(sessionId, agentId, error);
      throw new TranscriptUnavailable();
    }
    this.options.log?.debug("conversation_read", {
      sessionId,
      agentId,
      messages: mapped.length,
      ms: Math.round(clock() - started),
    });
    return mapped;
  }

  private logFailure(sessionId: string, agentId: string | null, error: unknown): void {
    this.options.log?.warn("conversation_read_failed", {
      sessionId,
      agentId,
      name: error instanceof Error ? error.name : "unknown",
    });
  }
}
