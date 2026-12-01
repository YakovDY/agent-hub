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
import { CONVERSATION_PAGE_LIMIT, type ConversationPage } from "@agent-hub/contract";
import {
  type ConversationReader,
  flatItems,
  type MappedMessage,
} from "../adapters/transcript/index.ts";
import type { Logger } from "../log.ts";
import type { SessionRecord } from "../store/sessions.ts";
import { type HistoryProject, HistoryUnavailable, type ProjectHistory } from "./history.ts";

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
    if (!isPlainId(sessionId)) throw new SessionNotFound();
    const record = this.options.session(sessionId);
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
    return {
      sessionId,
      agentId: null,
      live: located.live,
      ...pageItems(flatItems(mapped), request),
    };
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
