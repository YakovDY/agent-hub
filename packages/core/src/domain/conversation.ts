/**
 * Conversation reads (R1, AD-38; FB-49 P5), shared by the GET routes, the conversation hub and
 * the artifact `/file` route. The core is the hub-generic layer: it locates a session (the
 * roster's record, else the project history), asks the session's provider for a page, an outline
 * or a subagent trace through the gateway (`conversation.page`, `conversation.outline`), and
 * merges what only the hub knows, the FB-72 setting records. Reading a transcript is the
 * plugin's work (`packages/provider-claude/src/conversation.ts` for Claude); what it needs from
 * the hub to mark the items goes with the request (FB-94: `at`, `hub`).
 *
 * Locate: a roster record whose project is still registered gives `dir` = its `cwd` and
 * `live`; otherwise the project histories of the registered projects (`ProjectHistory.locate`,
 * 30 s cache) give `dir` and `live: false` and are read by the provider that listed it.
 * Anything else is `session_not_found`. A session of a provider without the
 * conversation capability is `transcript_unavailable` (FB-15).
 *
 * Paging: the plugin pages the transcript by itemId. The core wraps its `olderCursor` with the
 * time the page started at, so the next older page knows which window of setting records it
 * owns: `[its first item's time, the newer page's first time)`; a record between two pages
 * ends on the older page's tail. Nothing read here is stored or logged: logs carry ids,
 * counts and durations.
 */
import {
  CONVERSATION_PAGE_LIMIT,
  type ConversationItem,
  type ConversationOutline,
  type ConversationPage,
  ErrorCodes,
} from "@agent-hub/contract";
import type {
  HubRecords,
  OpArgs,
  OpName,
  OpValue,
  SessionPlace,
} from "@agent-hub/contract/provider/v2";
import { ApiError } from "../api/errors.ts";
import type { Logger } from "../log.ts";
import type { SessionRecord } from "../store/sessions.ts";
import { type HistoryProject, HistoryUnavailable, type ProjectHistory } from "./history.ts";
import { mergeSettingItems } from "./session-settings.ts";

/** Unknown session, or one outside every registered root: 404 `session_not_found`. */
export class SessionNotFound extends Error {
  constructor() {
    super("session not found");
    this.name = "SessionNotFound";
  }
}

/** The read failed, or a not-live session has no transcript: 503. */
export class TranscriptUnavailable extends Error {
  constructor() {
    super("transcript unavailable");
    this.name = "TranscriptUnavailable";
  }
}

/** FB-113: a not-live session certainly has no transcript: 404, no use retrying. */
export class TranscriptMissing extends TranscriptUnavailable {
  constructor() {
    super();
    this.name = "TranscriptMissing";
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

/** Where a session's transcript is read from. */
export interface LocatedSession {
  sessionId: string;
  projectId: string;
  /** The session's own `cwd` under a registered root. */
  dir: string;
  live: boolean;
  /** FB-101: the title the history list shows for the session, null when none is known. */
  title?: string | null;
}

/** Who a gateway call goes to: the provider of a roster session, or a named provider. */
export type GatewayTarget =
  | { sessionId: string }
  | { provider: string }
  | { provider: string; sessionId: string };

/** The part of the provider gateway the service uses (domain code never imports `providers/`). */
export interface ConversationGateway {
  call<O extends OpName>(target: GatewayTarget, op: O, args: OpArgs<O>): Promise<OpValue<O>>;
}

export interface ConversationServiceOptions {
  /** The unprefixed provider; null when none is connected. */
  defaultProvider: () => string | null;
  gateway: ConversationGateway;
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
  /** Whether a provider serves conversations (capability); default: yes. */
  hasConversation?: (provider: string) => boolean;
  /**
   * FB-94: the hub's own records of a session, sent to a provider of this computer with the reads
   * that mark items by them.
   */
  hubRecords?: (sessionId: string) => HubRecords | undefined;
  log?: Logger;
}

export interface PageRequest {
  /** `olderCursor` of a previous page; null = the newest page. */
  before: string | null;
  limit: number;
}

/** Claude Code session ids: plain tokens only (never a path); the plugin checks them again. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** The core's cursor: the plugin's `olderCursor` plus the time its newer neighbour began at. */
function wrapCursor(inner: string, upper: number | null): string {
  return Buffer.from(JSON.stringify({ p: inner, u: upper }), "utf8").toString("base64url");
}

/** The inner cursor a plugin may send (opaque, at most this long). */
const INNER_CURSOR_MAX = 1024;
/** The wrapped form: base64url of `{p, u}` around an inner cursor, with headroom. */
const OUTER_CURSOR_MAX = Math.ceil(((INNER_CURSOR_MAX + 64) * 4) / 3) + 64;

function unwrapCursor(cursor: string): { inner: string; upper: number | null } {
  if (cursor.length > OUTER_CURSOR_MAX || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    throw new BadConversationCursor();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new BadConversationCursor();
  }
  const { p, u, b } = (parsed ?? {}) as { p?: unknown; u?: unknown; b?: unknown };
  // The pre-P5 cursor form `{b: itemId}` is the plugin's own cursor: pass it through whole.
  if (p === undefined && typeof b === "string" && b !== "") {
    return { inner: cursor, upper: null };
  }
  if (typeof p !== "string" || p === "" || p.length > INNER_CURSOR_MAX)
    throw new BadConversationCursor();
  if (u !== null && (typeof u !== "number" || !Number.isFinite(u))) {
    throw new BadConversationCursor();
  }
  return { inner: p, upper: u };
}

function timeOf(item: ConversationItem): number | null {
  if (item.at === null) return null;
  const ms = Date.parse(item.at);
  return Number.isNaN(ms) ? null : ms;
}

/** A plugin's failure as the domain's error (anything unlisted reads as an unavailable transcript). */
function domainError(error: unknown): unknown {
  if (!(error instanceof ApiError)) return error;
  switch (error.code) {
    case ErrorCodes.sessionNotFound:
      return new SessionNotFound();
    case ErrorCodes.subagentNotFound:
      return new SubagentNotFound();
    case ErrorCodes.badRequest:
      return new BadConversationCursor();
    case ErrorCodes.transcriptMissing:
      return new TranscriptMissing();
    default:
      return new TranscriptUnavailable();
  }
}

/** FB-101: the page's `session` field: the project and the history's title of the located session. */
function sessionInfo(
  located: LocatedSession,
  held?: string | null,
): { projectId: string; title: string | null } {
  return { projectId: located.projectId, title: located.title ?? held ?? null };
}

/** Whether `later` marks something `before` did not: a new message, answer or file. */
function gained(before: HubRecords, later: HubRecords): boolean {
  const more = (known: readonly string[], now: readonly string[]) => {
    const seen = new Set(known);
    return now.some((one) => !seen.has(one));
  };
  return (
    more(before.messages.hashes, later.messages.hashes) ||
    more(before.messages.ids, later.messages.ids) ||
    more(Object.keys(before.answers), Object.keys(later.answers)) ||
    more(Object.keys(before.uploads), Object.keys(later.uploads))
  );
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
    if (record && record.provider !== this.options.defaultProvider()) {
      // FB-15: only a plugin that declares the conversation capability serves one; the gateway
      // refuses the call otherwise (`unsupported`), which the reads below report as unavailable.
      if (this.options.project(record.projectId) === null) throw new TranscriptUnavailable();
      if (this.options.hasConversation?.(record.provider) === false) {
        throw new TranscriptUnavailable();
      }
      return {
        sessionId,
        projectId: record.projectId,
        dir: record.cwd,
        live: record.live,
        title: this.recordTitle(record),
      };
    }
    // FB-49 P14: a session only another provider's history lists.
    const plugin = record ? null : (this.options.history.providerOfId?.(sessionId) ?? null);
    if (plugin === null && !ID_PATTERN.test(sessionId)) throw new SessionNotFound();
    if (plugin !== null && this.options.hasConversation?.(plugin) === false) {
      throw new TranscriptUnavailable();
    }
    if (record && this.options.project(record.projectId) !== null) {
      return {
        sessionId,
        projectId: record.projectId,
        dir: record.cwd,
        live: record.live,
        title: this.recordTitle(record),
      };
    }
    let found: { projectId: string; dir: string; title?: string | null } | null;
    try {
      found = await this.options.history.locate(sessionId, this.options.projects());
    } catch (error) {
      if (error instanceof HistoryUnavailable) throw new TranscriptUnavailable();
      throw error;
    }
    if (found === null) throw new SessionNotFound();
    return {
      sessionId,
      projectId: found.projectId,
      dir: found.dir,
      live: false,
      title: found.title ?? null,
    };
  }

  /** The title of a stored session as the history list shows it (the hub's own name first). */
  private recordTitle(record: SessionRecord): string | null {
    return record.hubTitle ?? record.title;
  }

  /** `at` of a read of this session; a machine's session takes none. */
  placeOf(located: LocatedSession): { at?: SessionPlace } {
    const project = this.options.project(located.projectId);
    if (project === null || project.owner != null) return {};
    return { at: { projectRoot: project.rootPath, cwd: located.dir } };
  }

  /**
   * FB-49 P14: whether a plugin's history lists `sessionId` in a registered, not ignored place
   * (no conversation capability needed). Throws `SessionNotFound` or `TranscriptUnavailable`.
   */
  async locateListed(sessionId: string): Promise<LocatedSession> {
    let found: { projectId: string; dir: string; title?: string | null } | null;
    try {
      found = await this.options.history.locate(sessionId, this.options.projects());
    } catch (error) {
      if (error instanceof HistoryUnavailable) throw new TranscriptUnavailable();
      throw error;
    }
    if (found === null) throw new SessionNotFound();
    return {
      sessionId,
      projectId: found.projectId,
      dir: found.dir,
      live: false,
      title: found.title ?? null,
    };
  }

  /**
   * The session's provider: its roster record's, else the other provider whose history lists it
   * (by id prefix, P14), else the unprefixed one (the history's first source).
   */
  private target(sessionId: string): GatewayTarget {
    if (this.options.session(sessionId)) return { sessionId };
    const plugin = this.options.history.providerOfId?.(sessionId) ?? null;
    // FB-83: a prefixed id that no history claims is another provider's, never the unprefixed one's.
    if (plugin !== null) return { provider: plugin, sessionId };
    const fallback = sessionId.includes(":") ? null : this.options.defaultProvider();
    if (fallback === null) throw new SessionNotFound();
    return { provider: fallback };
  }

  private async call<O extends "conversation.page" | "conversation.outline">(
    sessionId: string,
    op: O,
    args: OpArgs<O>,
  ): Promise<OpValue<O>> {
    try {
      return await this.options.gateway.call(this.target(sessionId), op, args);
    } catch (error) {
      const mapped = domainError(error);
      if (mapped instanceof TranscriptUnavailable) {
        this.options.log?.warn("conversation_read_failed", {
          sessionId,
          name: error instanceof ApiError ? error.code : "unknown",
        });
      }
      throw mapped;
    }
  }

  /**
   * A read whose items the provider marks by the hub's records. They are taken before the provider
   * reads: when a message was sent or a question answered meanwhile, the transcript may hold it
   * already and the records sent did not, so the read is done once more with the new ones.
   */
  private async marked<O extends "conversation.page" | "conversation.outline">(
    located: LocatedSession,
    op: O,
    args: Omit<OpArgs<O>, "at" | "hub">,
  ): Promise<OpValue<O>> {
    const { sessionId } = located;
    const place = this.placeOf(located);
    const hub = place.at ? this.options.hubRecords?.(sessionId) : undefined;
    const ask = (records: HubRecords | undefined) =>
      this.call(sessionId, op, {
        ...args,
        ...place,
        ...(records === undefined ? {} : { hub: records }),
      } as OpArgs<O>);
    const value = await ask(hub);
    if (hub === undefined) return value;
    const later = this.options.hubRecords?.(sessionId);
    return later !== undefined && gained(hub, later) ? ask(later) : value;
  }

  /** One page of the session's conversation, with the hub's setting records merged in. */
  async page(sessionId: string, request: PageRequest): Promise<ConversationPage> {
    const located = await this.locate(sessionId);
    const cursor = request.before === null ? null : unwrapCursor(request.before);
    const limit = Math.min(
      CONVERSATION_PAGE_LIMIT.max,
      Math.max(CONVERSATION_PAGE_LIMIT.min, request.limit),
    );
    const page = await this.marked(located, "conversation.page", {
      sessionId,
      ...(cursor === null ? {} : { before: cursor.inner }),
      limit,
    });
    // The window of setting records this page owns: from its first timed item (unbounded when
    // nothing is older) up to where the newer page began (unbounded for the newest page).
    const upper =
      cursor === null ? Number.POSITIVE_INFINITY : (cursor.upper ?? Number.POSITIVE_INFINITY);
    const firstAt = page.items.map(timeOf).find((at): at is number => at !== null) ?? null;
    const lower = page.olderCursor === null ? Number.NEGATIVE_INFINITY : (firstAt ?? upper);
    const extra = (this.options.settingItems?.(sessionId) ?? []).filter((item) => {
      const at = timeOf(item);
      return at === null ? upper === Number.POSITIVE_INFINITY : at >= lower && at < upper;
    });
    const items = extra.length === 0 ? page.items : mergeSettingItems(page.items, extra);
    return {
      sessionId,
      agentId: null,
      live: page.live,
      items,
      olderCursor:
        page.olderCursor === null
          ? null
          : wrapCursor(page.olderCursor, firstAt ?? (Number.isFinite(upper) ? upper : null)),
      headItemId: page.headItemId,
      truncated: page.truncated,
      ...(page.historyStartsAt ? { historyStartsAt: page.historyStartsAt } : {}),
      session: sessionInfo(located, page.heldTitle),
    };
  }

  /**
   * The live catch-up (the hub's read): the transcript's items strictly after `after` (null =
   * the newest `limit`), oldest first, `reset: true` when the anchor is gone or more than one
   * page arrived. Setting records are not merged: the live stream follows the transcript only
   * (the hub reloads its subscribers when a record joins). `olderCursor` is set when the page
   * of a null `after` did not reach the start.
   */
  async pageAfter(
    sessionId: string,
    after: string | null,
    limit: number,
  ): Promise<ConversationPage> {
    const { heldTitle: _held, ...page } = await this.after(
      await this.locate(sessionId),
      after,
      limit,
    );
    return { ...page, sessionId };
  }

  private after(
    located: LocatedSession,
    after: string | null,
    limit: number,
  ): Promise<OpValue<"conversation.page">> {
    return this.marked(located, "conversation.page", {
      sessionId: located.sessionId,
      ...(after === null ? {} : { after }),
      limit: Math.min(CONVERSATION_PAGE_LIMIT.max, Math.max(CONVERSATION_PAGE_LIMIT.min, limit)),
    });
  }

  /**
   * `GET …/conversation?after=` (FB-83): `pageAfter` of a located session, in the route's shape.
   * `reset: true`: the items are the newest page, not the continuation. A plugin may answer a
   * reset without items (Claude's does), so that page is read here.
   */
  async catchUp(sessionId: string, after: string, limit: number): Promise<ConversationPage> {
    const located = await this.locate(sessionId);
    const { heldTitle, ...page } = await this.after(located, after, limit);
    if (page.reset)
      return { ...(await this.page(sessionId, { before: null, limit })), reset: true };
    return {
      ...page,
      sessionId,
      agentId: null,
      olderCursor: page.olderCursor === null ? null : wrapCursor(page.olderCursor, null),
      session: sessionInfo(located, heldTitle),
    };
  }

  /** The outline (or the matches of `query`) over the whole transcript; nothing is kept. */
  async outline(sessionId: string, query: string | null): Promise<ConversationOutline> {
    const located = await this.locate(sessionId);
    const outline = await this.marked(located, "conversation.outline", {
      sessionId,
      ...(query === null ? {} : { q: query }),
    });
    // Setting records are no outline entries (neither user nor assistant text): nothing to merge.
    return { ...outline, sessionId };
  }

  /** One page of a subagent's trace (read on request only, not streamed). */
  async subagentPage(
    sessionId: string,
    agentId: string,
    request: PageRequest,
  ): Promise<ConversationPage> {
    const located = await this.locate(sessionId);
    const cursor = request.before === null ? null : unwrapCursor(request.before);
    const limit = Math.min(
      CONVERSATION_PAGE_LIMIT.max,
      Math.max(CONVERSATION_PAGE_LIMIT.min, request.limit),
    );
    const page = await this.call(sessionId, "conversation.page", {
      sessionId,
      agentId,
      ...(cursor === null ? {} : { before: cursor.inner }),
      limit,
      ...this.placeOf(located),
    });
    // A subagent trace has no hub records: its cursor is the plugin's, wrapped with no window.
    return {
      sessionId,
      agentId,
      live: page.live,
      items: page.items,
      olderCursor: page.olderCursor === null ? null : wrapCursor(page.olderCursor, null),
      headItemId: page.headItemId,
      truncated: page.truncated,
      session: sessionInfo(located, page.heldTitle),
    };
  }
}
