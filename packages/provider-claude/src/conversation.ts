/**
 * The Claude plugin's conversation reads (R1, AD-38; FB-49 P5): locate a session, read its
 * transcript through the SDK reader, and page the items by itemId. The core asks for them
 * through `conversation.page` and `conversation.outline` (`read-ops.ts`); what is hub-generic
 * (the hub's own setting records, the merge by time, subscriptions) stays in the core.
 *
 * Locate: a roster record whose project is still registered gives `dir` = its `cwd` and
 * `live`; otherwise the place the hub found it in (`at`, FB-94); otherwise the plugin's own list
 * of the registered projects' sessions, `live: false`. Anything else is `session_not_found`,
 * without a read of the transcript. Every read is scoped to the one session id (C5).
 *
 * Absence is ambiguous: the SDK answers `[]` both for an empty and for a missing transcript.
 * `[]` for a live session is an empty page. For a not-live one the file says which it is (FB-113):
 * certainly none is `transcript_missing`, a file without a conversation is an empty page, and
 * anything else is `transcript_unavailable`.
 *
 * Paging: the newest `limit` items before the `before` cursor's item (`olderCursor` =
 * base64url JSON `{b: itemId}` of the page's first item; `headItemId` on the newest page
 * only). With `after` the items strictly after that itemId, oldest first, with `headItemId`
 * set; an unknown anchor (compaction, rewrite) answers the newest page with `reset: true`.
 * Nothing read here is stored or logged: logs carry ids, counts and durations.
 */

import type { SessionRecord } from "@agent-hub/contract";
import {
  COMPACTION_SUMMARY_PREFIX,
  CONVERSATION_OUTLINE_LIMITS,
  CONVERSATION_PAGE_LIMIT,
  type ConversationItem,
  type ConversationOutline,
  type ConversationOutlineEntry,
  type ConversationPage,
  injectedTag,
  typedCommand,
} from "@agent-hub/contract";
import { CLAUDE_PROVIDER } from "@agent-hub/contract/provider";
import { type HubRecords, ProviderError, type SessionPlace } from "@agent-hub/contract/provider/v2";
import {
  isInIgnoredFolder,
  isUnder,
  relativeCwdOf,
} from "@agent-hub/core/internal/domain/membership";
import type { Logger } from "@agent-hub/platform/log";
import {
  type ConversationReader,
  flatItems,
  type HistoryEntry,
  type MappedMessage,
} from "./transcript/types.ts";

/** A registered project of this computer. */
export interface ConversationProject {
  projectId: string;
  rootPath: string;
  ignoredFolders?: readonly string[];
}

/** Where a session's transcript is read from. */
export interface LocatedSession {
  sessionId: string;
  projectId: string;
  /** The session's own `cwd` under a registered root. */
  dir: string;
  live: boolean;
}

const notFound = () => new ProviderError("session_not_found");
const unavailable = () => new ProviderError("transcript_unavailable");
/** The time of the oldest readable item, when the read says something before it is gone. */
function startOf(
  mapped: readonly MappedMessage[],
  page: Pick<ConversationPage, "olderCursor">,
): { historyStartsAt?: string } {
  if (page.olderCursor !== null || mapped[0]?.missing !== true) return {};
  const at = flatItems(mapped).find((item) => item.at !== null)?.at;
  return at == null ? {} : { historyStartsAt: at };
}

const noSubagent = () => new ProviderError("subagent_not_found");
const badCursor = () => new ProviderError("bad_request", "bad cursor");

/** What the hub sends with a read (FB-94). */
export interface ReadContext {
  at?: SessionPlace | undefined;
  hub?: HubRecords | undefined;
}

/** Claude Code session ids and agent ids: plain tokens only (never a path). */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function isPlainId(value: string): boolean {
  return ID_PATTERN.test(value);
}

export function encodeItemCursor(itemId: string): string {
  return Buffer.from(JSON.stringify({ b: itemId }), "utf8").toString("base64url");
}

/** The cursor's itemId; throws `bad_request` for anything else. */
export function decodeItemCursor(cursor: string): string {
  if (!/^[A-Za-z0-9_-]{1,1024}$/.test(cursor)) throw badCursor();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw badCursor();
  }
  const b = (parsed as { b?: unknown } | null)?.b;
  if (typeof b !== "string" || b === "") throw badCursor();
  return b;
}

export interface ClaudeConversationOptions {
  reader: ConversationReader;
  /** The roster's record of a session, if it knows it. */
  session: (sessionId: string) => SessionRecord | undefined;
  /** The registered project of that id, or null. */
  project: (projectId: string) => ConversationProject | null;
  /** Every registered project. */
  projects: () => ConversationProject[];
  /** The sessions of these directories, as the history lists them (`listSessionsIn`). */
  list: (dirs: string[]) => Promise<Array<HistoryEntry & { cwd: string }>>;
  /** The folders of the project's sessions the plugin holds. */
  folders: (projectId: string) => string[];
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
    if (end < 0) throw badCursor();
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
  if (item.origin === "agent" || item.statusAsk === true || item.peer === true) return false;
  const text = item.text.trimStart();
  if (text === "[image]" || text === "[document]") return false;
  if (typedCommand(text) !== null) return item.author !== "system" && item.author !== "agent";
  return injectedTag(text) === null && !text.startsWith(COMPACTION_SUMMARY_PREFIX);
}

/** The text as the chat shows it: a typed command without the tags it is recorded with. */
function shownText(item: ConversationItem): string {
  const text = item.text ?? "";
  const command = item.kind === "user_text" ? typedCommand(text) : null;
  return command === null ? text : `${command.name} ${command.args}`.trim();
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
      entries: users.slice(-limit).map((item) => entry(item, firstLine(shownText(item)))),
      more: users.length > limit,
    };
  }
  const needle = query.toLowerCase();
  const entries: ConversationOutlineEntry[] = [];
  let more = false;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (!item || !isOutlineItem(item)) continue;
    const text = shownText(item);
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

/** Where the incremental `after` read left a watched session (see `ClaudeConversation.after`). */
interface Known {
  itemId: string | null;
  count: number;
  lastUuid: string | null;
  lastBlocks: number;
}

/** Sessions whose read position is remembered (a watched session is read again and again). */
const KNOWN_MAX = 64;

export class ClaudeConversation {
  private readonly options: ClaudeConversationOptions;
  private readonly known = new Map<string, Known>();

  constructor(options: ClaudeConversationOptions) {
    this.options = options;
  }

  /**
   * The session's `dir` and liveness. Throws `session_not_found` (unknown, malformed id, or
   * outside every registered root) and `transcript_unavailable` (a project could not be listed
   * and no other held it).
   */
  async locate(sessionId: string, at?: SessionPlace): Promise<LocatedSession> {
    const record = this.options.session(sessionId);
    if (record && record.provider !== CLAUDE_PROVIDER) throw notFound();
    if (!isPlainId(sessionId)) throw notFound();
    if (record && this.options.project(record.projectId) !== null) {
      return { sessionId, projectId: record.projectId, dir: record.cwd, live: record.live };
    }
    const projects = this.options.projects();
    if (at !== undefined) {
      const project = projects.find((p) => p.rootPath === at.projectRoot);
      if (project && isUnder(at.cwd, project.rootPath)) {
        return { sessionId, projectId: project.projectId, dir: at.cwd, live: false };
      }
    }
    let failed = false;
    for (const project of projects) {
      const { projectId, rootPath } = project;
      const listed = (cwd: string) =>
        isUnder(cwd, rootPath) &&
        !isInIgnoredFolder(relativeCwdOf(rootPath, cwd), project.ignoredFolders ?? []);
      const dirs = [rootPath, ...this.options.folders(projectId).filter(listed)];
      let found: (HistoryEntry & { cwd: string }) | undefined;
      try {
        found = (await this.options.list([...new Set(dirs)])).find(
          (entry) => entry.sessionId === sessionId && listed(entry.cwd),
        );
      } catch {
        failed = true;
        continue;
      }
      if (found) return { sessionId, projectId, dir: found.cwd, live: false };
    }
    throw failed ? unavailable() : notFound();
  }

  /**
   * Every message of the session, mapped; `transcript_unavailable` when the SDK throws. Scope
   * `recent` (default) is what the live paths read: the part after the last context compaction
   * (FB-93), whose first message carries `earlier` when a part before it exists. `all` also
   * reads that earlier part (on demand: older pages across a compaction, the outline, search).
   */
  async readAll(
    located: LocatedSession,
    scope: "recent" | "all" = "recent",
    hub?: HubRecords,
  ): Promise<MappedMessage[]> {
    return this.timed(located.sessionId, null, () =>
      this.options.reader.read(located.sessionId, located.dir, {
        ...(scope === "all" ? { scope } : {}),
        ...(hub ? { hub } : {}),
      }),
    );
  }

  /** The newest page (`before` null), the page before a cursor, or the items after one. */
  async page(
    sessionId: string,
    request: PageRequest & ReadContext & { after?: string },
  ): Promise<ConversationPage> {
    const located = await this.locate(sessionId, request.at);
    const { hub } = request;
    if (request.after !== undefined) {
      return this.after(located, request.after, request.limit, hub);
    }
    const mapped = await this.readAll(located, "recent", hub);
    if (mapped.length === 0) await this.requireTranscript(located);
    const items = flatItems(mapped);
    this.remember(located.sessionId, mapped);
    const earlier = mapped[0]?.earlier === true;
    if (request.before !== null && earlier) {
      // The cursor is the first item of the recent part, or an item before it: read through
      // the compaction (FB-93). The recent part never comes through here again.
      const itemId = decodeItemCursor(request.before);
      if (items.findIndex((item) => item.itemId === itemId) <= 0) {
        const whole = await this.readAll(located, "all", hub);
        const found = pageItems(flatItems(whole), request);
        return {
          sessionId,
          agentId: null,
          live: located.live,
          ...found,
          ...startOf(whole, found),
          headItemId: null,
        };
      }
    }
    const paged = pageItems(items, request);
    const first = paged.items[0];
    // The recent part starts at a compaction: "load earlier" goes on past it.
    if (earlier && paged.olderCursor === null && first) {
      paged.olderCursor = encodeItemCursor(first.itemId);
    }
    return {
      sessionId,
      agentId: null,
      live: located.live,
      ...paged,
      ...startOf(mapped, paged),
      headItemId: request.before === null ? (items.at(-1)?.itemId ?? null) : null,
    };
  }

  /**
   * The items strictly after `after`, oldest first, with `headItemId` set. When `after` is
   * the last item this process saw for the session, only the transcript's tail is read (the
   * offset trick of the live stream); otherwise the whole transcript is read. An anchor that
   * is gone (compaction, rewrite) answers the newest `limit` items with `reset: true`.
   */
  private async after(
    located: LocatedSession,
    after: string,
    limit: number,
    hub?: HubRecords,
  ): Promise<ConversationPage> {
    const { sessionId } = located;
    const known = this.known.get(sessionId);
    let offset = 0;
    let mapped: MappedMessage[] = [];
    if (known !== undefined && known.itemId === after && known.count > 0) {
      offset = known.count - 1;
      mapped = await this.timed(sessionId, null, () =>
        this.options.reader.read(sessionId, located.dir, { offset, ...(hub ? { hub } : {}) }),
      );
      if (mapped[0]?.uuid !== known.lastUuid) offset = 0;
    }
    if (offset === 0) mapped = await this.readAll(located, "recent", hub);
    if (mapped.length === 0 && offset === 0) await this.requireTranscript(located);
    let fresh: ConversationItem[] | null = null;
    let head: string | null = null;
    if (offset > 0 && known !== undefined) {
      const anchor = mapped[0];
      fresh = [...(anchor?.items.slice(known.lastBlocks) ?? []), ...flatItems(mapped.slice(1))];
      head = fresh.at(-1)?.itemId ?? known.itemId;
    } else {
      const items = flatItems(mapped);
      let index = items.findIndex((item) => item.itemId === after);
      head = items.at(-1)?.itemId ?? null;
      if (index >= 0) {
        fresh = items.slice(index + 1);
      } else if (mapped[0]?.earlier === true) {
        // The anchor may sit before a compaction that happened under an open page (FB-93).
        const full = flatItems(await this.readAll(located, "all", hub));
        index = full.findIndex((item) => item.itemId === after);
        if (index >= 0) fresh = full.slice(index + 1);
      }
    }
    this.remember(sessionId, mapped, offset, head);
    const cap = Math.min(limit, CONVERSATION_PAGE_LIMIT.max);
    if (fresh === null || fresh.length > cap) {
      // The anchor is gone, or more arrived than one page carries: the reader starts over.
      const items = flatItems(offset === 0 ? mapped : await this.readAll(located, "recent", hub));
      // The reader starts over: the items are not sent (the client reloads its page).
      return {
        sessionId,
        agentId: null,
        live: located.live,
        items: [],
        olderCursor: null,
        headItemId: items.at(-1)?.itemId ?? null,
        truncated: false,
        reset: true,
      };
    }
    return {
      sessionId,
      agentId: null,
      live: located.live,
      items: fresh,
      olderCursor: null,
      headItemId: head,
      truncated: fresh.some((item) => item.cut),
    };
  }

  /** Remembers where a read ended, so the next `after` equal to its head reads the tail only. */
  private remember(
    sessionId: string,
    mapped: readonly MappedMessage[],
    offset = 0,
    head?: string | null,
  ): void {
    const last = mapped.at(-1);
    const prior = this.known.get(sessionId);
    const itemId = head ?? flatItems(mapped).at(-1)?.itemId ?? (offset > 0 ? prior?.itemId : null);
    this.known.delete(sessionId);
    this.known.set(sessionId, {
      itemId: itemId ?? null,
      count: offset + mapped.length,
      lastUuid: last?.uuid ?? null,
      lastBlocks: last?.blocks ?? 0,
    });
    while (this.known.size > KNOWN_MAX) {
      const oldest = this.known.keys().next();
      if (oldest.done) break;
      this.known.delete(oldest.value);
    }
  }

  /** Drops what is remembered of a session (it is no longer watched). */
  forget(sessionId: string): void {
    this.known.delete(sessionId);
  }

  /** The outline (or the matches of `query`) over the whole transcript; nothing is kept. */
  async outline(
    sessionId: string,
    query: string | null,
    context: ReadContext = {},
  ): Promise<ConversationOutline> {
    const located = await this.locate(sessionId, context.at);
    const mapped = await this.readAll(located, "all", context.hub);
    if (mapped.length === 0) await this.requireTranscript(located);
    return outlineItems(flatItems(mapped), sessionId, query);
  }

  /** One page of a subagent's trace (read on request only, not streamed). */
  async subagentPage(
    sessionId: string,
    agentId: string,
    request: PageRequest & ReadContext,
  ): Promise<ConversationPage> {
    const located = await this.locate(sessionId, request.at);
    if (!isPlainId(agentId)) throw noSubagent();
    const { reader } = this.options;
    let agents: string[];
    try {
      agents = await reader.listSubagents(sessionId, located.dir);
    } catch (error) {
      this.logFailure(sessionId, agentId, error);
      throw unavailable();
    }
    if (!agents.includes(agentId)) throw noSubagent();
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

  /** After a read without a message: returns when an empty page is the truth, else throws. */
  private async requireTranscript(located: LocatedSession): Promise<void> {
    if (located.live) return;
    let state: string | undefined;
    try {
      state = await this.options.reader.transcript?.(located.sessionId, located.dir);
    } catch (error) {
      this.logFailure(located.sessionId, null, error);
    }
    if (state === "missing") throw new ProviderError("transcript_missing");
    if (state !== "empty") throw unavailable();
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
      throw unavailable();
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
