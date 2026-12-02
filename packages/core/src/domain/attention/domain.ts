/**
 * The attention domain (AD-50, AD-51): every attention request, its lifecycle and the
 * compare-and-set that makes the first answer win. E03 story 1 feeds it from host frames only
 * (`permission.request`, `permission.closed`, `ready.pending`, HL4) and answers through the
 * host channel (AD-54).
 *
 * Lifecycle: `open → answered_in_hub | answered_elsewhere | gone`, with the internal
 * `answering` claim (never on the wire) between `open` and `answered_in_hub`:
 *
 * - `answer()` is synchronous up to the claim: unknown → 404; claimed → wait for that answer,
 *   then try again; not open → 409 `already_resolved`; invalid body → 400 (still open); then
 *   claim and await the channel.
 * - A signal that would resolve a claimed request (host close, HL4) is held: an ack ok wins
 *   over it; a failed channel applies it (409); with none the request is open again (502).
 * - Every state move is one synchronous transaction; nothing is held across an await; events
 *   go out after the commit.
 *
 * Content rule (AD-18, AD-51): the tool input, its display text and the suggestions live in
 * memory and in `detail_json` only while open; events and the snapshot carry summaries; logs
 * carry ids, states, codes and durations. Deny messages are passed through and never kept.
 */
import {
  type Attention,
  type AttentionDetail,
  type AttentionSummary,
  ErrorCodes,
  EventTypes,
  type ResolvedBy,
  toTime,
} from "@agent-hub/contract";
import type { PermissionClosedFrame, PermissionRequestFrame } from "@agent-hub/contract/host";
import { ulid } from "ulid";
import type { ChannelOutcome, Responder } from "../../actuators/approval-responder.ts";
import type { EventBus } from "../../events/bus.ts";
import type { Logger } from "../../log.ts";
import {
  type AttentionResolution,
  type AttentionRow,
  getAttention,
  getAttentionByToolUse,
  insertAttention,
  listRecentAttention,
  reopenAttention,
  resolveAttention,
  sweepOpenAttention,
} from "../../store/attention.ts";
import { inTransaction } from "../../store/commands.ts";
import type { Db } from "../../store/db.ts";
import type { Roster } from "../roster.ts";
import type { HostSignal } from "../signals.ts";
import { inputText } from "./input-text.ts";
import { type OfferedSuggestion, sessionSuggestions } from "./suggestions.ts";

/** `state=recent` lists requests resolved in the last this many ms (`attentionRecentHours`). */
export const RECENT_MS = 24 * 3_600_000;

/** A resolution a signal asks for while the request is claimed (applied if the channel fails). */
interface Held {
  state: "gone" | "answered_elsewhere";
  resolvedBy: NonNullable<ResolvedBy>;
}

interface Claim {
  /** Resolves when the claiming answer finished (either way). */
  done: Promise<void>;
  held: Held | null;
}

/** An open request in memory (the only place its input and raw suggestions live). */
interface Live {
  row: AttentionRow;
  detail: AttentionDetail;
  input: Record<string, unknown>;
  offered: OfferedSuggestion[];
  claim: Claim | null;
}

export interface AnswerInput {
  attentionId: string;
  behavior: "allow" | "deny";
  /** Deny only; passed to the agent, never stored or logged. */
  message?: string | undefined;
  suggestionId?: string | undefined;
  /** Questions only (story 3.3); refused for permissions. */
  answers?: Record<string, string> | undefined;
  deviceId: string | null;
}

export type AnswerOutcome =
  | { ok: true; summary: AttentionSummary }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      details?: Record<string, unknown>;
    };

export interface AttentionDomainOptions {
  db: Db;
  bus: EventBus;
  log: Logger;
  roster: Pick<Roster, "entry" | "wireIfInRoster">;
  responder: Responder;
  /** At least one paired interface is connected now (AD-59 `desk`). */
  desk: () => boolean;
  /** The name of a paired device, or null once it was revoked. */
  deviceName: (deviceId: string) => string | null;
  now?: () => number;
  newId?: () => string;
}

function failure(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): AnswerOutcome {
  return details
    ? { ok: false, status, code, message, details }
    : { ok: false, status, code, message };
}

/** A log-safe word: at most 32 characters of `[A-Za-z0-9_]`, else `other`. */
function logWord(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,32}$/.test(value) ? value : "other";
}

/**
 * `type:destination[keys]` of each suggestion Claude Code sent (all destinations, metadata
 * only), e.g. `setMode:session[destination,mode,type]`.
 */
export function suggestionShapes(suggestions: readonly unknown[] | null): string[] {
  return (suggestions ?? []).slice(0, 16).map((suggestion) => {
    if (typeof suggestion !== "object" || suggestion === null) return "other";
    const record = suggestion as Record<string, unknown>;
    const keys = Object.keys(record).map(logWord).sort().join(",");
    return `${logWord(record.type)}:${logWord(record.destination)}[${keys}]`;
  });
}

export class AttentionDomain {
  private readonly options: AttentionDomainOptions;
  private readonly now: () => number;
  private readonly newId: () => string;
  /** Open requests by `att_` id. */
  private readonly live = new Map<string, Live>();

  constructor(options: AttentionDomainOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => `att_${ulid()}`);
  }

  /**
   * Boot (before any host link): rows left open by a previous core run are `gone` by
   * `reconcile`, their detail dropped (story 3.4 replaces this with re-classification).
   */
  boot(): number {
    const swept = inTransaction(this.options.db, () =>
      sweepOpenAttention(this.options.db, this.now()),
    );
    if (swept > 0) this.options.log.info("attention_boot_swept", { count: swept });
    return swept;
  }

  /** Open requests of a session (`Session.attentionCount`); a claimed one still counts. */
  count(sessionId: string): number {
    let count = 0;
    for (const live of this.live.values()) if (live.row.sessionId === sessionId) count += 1;
    return count;
  }

  /** Open requests, oldest first (`Snapshot.attention`). */
  openSummaries(): AttentionSummary[] {
    return [...this.live.values()]
      .map((live) => live.row)
      .sort((a, b) => a.openedAt - b.openedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((row) => this.summary(row));
  }

  /** `GET /api/v1/attention`: open (oldest first) or resolved in the last 24 h (newest first). */
  list(state: "open" | "recent", limit: number): AttentionSummary[] {
    if (state === "open") return this.openSummaries().slice(0, limit);
    return listRecentAttention(this.options.db, this.now() - RECENT_MS, limit).map((row) =>
      this.summary(row),
    );
  }

  /** `GET /api/v1/attention/{id}`: the detail while open, else null; null for an unknown id. */
  get(id: string): Attention | null {
    const live = this.live.get(id);
    if (live) return { summary: this.summary(live.row), detail: live.detail };
    const row = getAttention(this.options.db, id);
    return row ? { summary: this.summary(row), detail: null } : null;
  }

  /**
   * A removed project's rows went with it (cascade): its open requests leave memory without
   * events (clients drop them on `project.removed`). An answer in flight still finishes.
   */
  forgetProject(projectId: string): void {
    for (const [id, live] of this.live) {
      if (live.row.projectId === projectId) this.live.delete(id);
    }
  }

  // --- producers (host frames, after the roster applied them) ------------------------------

  /** A `permission.request` or `permission.closed` frame of a session's host. */
  hostPermission(sessionId: string, frame: PermissionRequestFrame | PermissionClosedFrame): void {
    if (frame.t === "permission.request") {
      this.open(sessionId, frame);
      return;
    }
    const live = this.byHostRequest(sessionId, frame.requestId);
    if (!live) return;
    if (frame.reason === "answered") {
      // Our own answer is confirmed by its ack; anything else answered it elsewhere.
      if (live.claim) return;
      this.resolveOrHold(live, { state: "answered_elsewhere", resolvedBy: "elsewhere" });
      return;
    }
    // The host closes with `interrupted` on an interrupt and with `cancelled` when it stops or
    // ends (before `exiting`), or when the CLI cancels the request.
    this.resolveOrHold(live, {
      state: "gone",
      resolvedBy: frame.reason === "interrupted" ? "interrupt" : "session_end",
    });
  }

  /**
   * HL1 `ready` (its `pending` opens unknown requests and ends the session's other host
   * requests) and HL4 (`exiting`, or the link lost with the host gone: every request of the
   * session is gone by `session_end`). A link lost with the host alive keeps them open.
   */
  hostSignal(signal: HostSignal): void {
    const { sessionId, frame } = signal;
    switch (frame.t) {
      case "ready": {
        const pending = new Set(frame.pending.map((request) => request.requestId));
        for (const live of this.ofSession(sessionId)) {
          if (live.row.channel === "host" && !pending.has(live.row.hostRequestId ?? "")) {
            this.resolveOrHold(live, { state: "gone", resolvedBy: "reconcile" });
          }
        }
        for (const request of frame.pending) this.open(sessionId, request);
        break;
      }
      case "exiting":
        this.end(sessionId);
        break;
      case "link_lost":
        if (!frame.hostAlive) this.end(sessionId);
        break;
      default:
        break;
    }
  }

  // --- answers -------------------------------------------------------------------------

  /** `attention.answer` (AD-50 compare-and-set, AD-54 routing). */
  async answer(input: AnswerInput): Promise<AnswerOutcome> {
    for (;;) {
      const live = this.live.get(input.attentionId);
      if (!live) return this.notOpen(input.attentionId);
      if (live.claim) {
        // Another answer is in flight: its outcome decides; then compare again.
        await live.claim.done;
        continue;
      }
      if (input.answers !== undefined) {
        return failure(400, ErrorCodes.badRequest, "answers are only for questions.");
      }
      let suggestion: OfferedSuggestion | null = null;
      if (input.suggestionId !== undefined) {
        if (input.behavior !== "allow") {
          return failure(400, ErrorCodes.badRequest, "A suggestion goes only with allow.");
        }
        suggestion = live.offered.find((o) => o.suggestionId === input.suggestionId) ?? null;
        if (suggestion === null) {
          return failure(400, ErrorCodes.badRequest, "This request offers no such suggestion.");
        }
      }
      if (live.row.channel === "none") {
        return failure(422, ErrorCodes.notAnswerable, "The hub cannot answer this request.", {
          answerAt: null,
        });
      }
      return this.claimAndSend(live, input, suggestion);
    }
  }

  private async claimAndSend(
    live: Live,
    input: AnswerInput,
    suggestion: OfferedSuggestion | null,
  ): Promise<AnswerOutcome> {
    const { log, responder } = this.options;
    const { row } = live;
    let release = (): void => {};
    const claim: Claim = {
      done: new Promise<void>((resolve) => {
        release = resolve;
      }),
      held: null,
    };
    live.claim = claim;
    const started = this.now();
    const typed = input.message?.trim() ?? "";
    let outcome: ChannelOutcome;
    try {
      outcome = await responder.answer(
        {
          sessionId: row.sessionId,
          channel: row.channel,
          hostRequestId: row.hostRequestId,
          input: live.input,
        },
        {
          behavior: input.behavior,
          message: input.behavior === "deny" && typed.length > 0 ? (input.message ?? null) : null,
          suggestion: suggestion?.suggestion ?? null,
        },
      );
    } catch (error) {
      outcome = { kind: "failed", why: error instanceof Error ? error.name : "error" };
    }
    live.claim = null;
    try {
      const ms = this.now() - started;
      if (outcome.kind === "ok") {
        const summary = this.resolve(live, {
          state: "answered_in_hub",
          resolvedAt: this.now(),
          resolvedBy: "hub",
          decision: input.behavior,
          deviceId: input.deviceId,
        });
        log.info("attention_answered", {
          id: row.id,
          sessionId: row.sessionId,
          channel: row.channel,
          decision: input.behavior,
          suggestion: suggestion?.suggestionId ?? null,
          ms,
        });
        return { ok: true, summary };
      }
      const held = claim.held;
      if (held !== null || outcome.kind === "gone") {
        const summary = this.resolve(live, {
          state: held?.state ?? "gone",
          resolvedAt: this.now(),
          resolvedBy: held?.resolvedBy ?? "session_end",
          decision: null,
          deviceId: null,
        });
        log.info("attention_answer_lost", {
          id: row.id,
          sessionId: row.sessionId,
          code: outcome.kind === "gone" ? outcome.code : outcome.why,
          ms,
        });
        return this.alreadyResolved(summary.state, summary.resolvedBy);
      }
      log.warn("attention_channel_failed", {
        id: row.id,
        sessionId: row.sessionId,
        channel: row.channel,
        why: outcome.why,
        ms,
      });
      return failure(502, ErrorCodes.channelFailed, "The session host did not take the answer.");
    } finally {
      release();
    }
  }

  private notOpen(id: string): AnswerOutcome {
    const row = getAttention(this.options.db, id);
    if (!row) return failure(404, ErrorCodes.attentionNotFound, "Unknown attention request.");
    return this.alreadyResolved(row.state, row.resolvedBy);
  }

  private alreadyResolved(state: string, resolvedBy: ResolvedBy): AnswerOutcome {
    return failure(409, ErrorCodes.alreadyResolved, "This request was already resolved.", {
      state,
      resolvedBy,
    });
  }

  // --- lifecycle -----------------------------------------------------------------------

  private open(sessionId: string, frame: PermissionRequestFrame): void {
    const { db, log, roster } = this.options;
    if (this.byHostRequest(sessionId, frame.requestId)) return;
    if (frame.toolName === "AskUserQuestion") {
      // Questions open with story 3.3; until then the session shows `waiting` as in E02.
      log.info("attention_skipped", { sessionId, requestId: frame.requestId, reason: "question" });
      return;
    }
    const entry = roster.entry(sessionId);
    if (!entry) {
      log.warn("attention_skipped", { sessionId, requestId: frame.requestId, reason: "unknown" });
      return;
    }
    const offered = sessionSuggestions(frame.suggestions);
    const text = inputText(frame.toolName, frame.input);
    const detail: AttentionDetail = {
      title: null,
      description: frame.decisionReason,
      inputText: text.text,
      cut: text.cut,
      questions: [],
      suggestions: offered.map(({ suggestionId, label }) => ({ suggestionId, label })),
    };
    const at = this.now();
    const row: AttentionRow = {
      id: this.newId(),
      sessionId,
      projectId: entry.record.projectId,
      agentId: frame.agentId,
      kind: "permission",
      toolName: frame.toolName,
      toolUseId: frame.toolUseId,
      hostRequestId: frame.requestId,
      channel: "host",
      state: "open",
      openedAt: at,
      resolvedAt: null,
      resolvedBy: null,
      decision: null,
      deviceId: null,
      desk: this.options.desk(),
    };
    try {
      inTransaction(db, () => {
        // A row of the same tool call already resolved (the boot sweep, then the host's
        // `ready.pending`) opens again under its own id.
        const earlier = getAttentionByToolUse(db, sessionId, frame.toolUseId);
        if (earlier) {
          row.id = earlier.id;
          reopenAttention(db, row, detail);
        } else {
          insertAttention(db, row, detail);
        }
      });
    } catch (error) {
      // Memory (and so the snapshot) still holds it: the user can answer it.
      log.error("attention_store_failed", {
        id: row.id,
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
    this.live.set(row.id, { row, detail, input: frame.input, offered, claim: null });
    log.info("attention_opened", {
      id: row.id,
      sessionId,
      kind: row.kind,
      toolName: row.toolName,
      channel: row.channel,
      suggestions: offered.length,
      // Shapes only (type, destination, field names): no rule content, no paths (drift record).
      suggestionShapes: suggestionShapes(frame.suggestions).join(" "),
    });
    this.options.bus.publish(EventTypes.attentionOpened, { attention: this.summary(row) });
    this.countChanged(sessionId, at);
  }

  private end(sessionId: string): void {
    for (const live of this.ofSession(sessionId)) {
      this.resolveOrHold(live, { state: "gone", resolvedBy: "session_end" });
    }
  }

  /** Resolves now, or holds the resolution while an answer is in flight (first held wins). */
  private resolveOrHold(live: Live, held: Held): void {
    if (live.claim) {
      live.claim.held ??= held;
      return;
    }
    this.resolve(live, {
      state: held.state,
      resolvedAt: this.now(),
      resolvedBy: held.resolvedBy,
      decision: null,
      deviceId: null,
    });
  }

  /** Leaves `open`: one transaction (detail nulled), memory dropped, then the events. */
  private resolve(live: Live, resolution: AttentionResolution): AttentionSummary {
    const { db, log, bus } = this.options;
    const { row } = live;
    this.live.delete(row.id);
    try {
      inTransaction(db, () => resolveAttention(db, row.id, resolution));
    } catch (error) {
      log.error("attention_store_failed", {
        id: row.id,
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
    const resolved: AttentionRow = { ...row, ...resolution };
    live.row = resolved;
    const summary = this.summary(resolved);
    log.info("attention_resolved", {
      id: row.id,
      sessionId: row.sessionId,
      state: resolution.state,
      resolvedBy: resolution.resolvedBy,
      decision: resolution.decision,
      waitMs: resolution.resolvedAt - row.openedAt,
    });
    bus.publish(EventTypes.attentionResolved, { attention: summary });
    this.countChanged(row.sessionId, resolution.resolvedAt);
    return summary;
  }

  /** `session.updated` for the new `attentionCount` (the roster's record did not change). */
  private countChanged(sessionId: string, at: number): void {
    const session = this.options.roster.wireIfInRoster(sessionId, at);
    if (session) this.options.bus.publish(EventTypes.sessionUpdated, { session });
  }

  private byHostRequest(sessionId: string, requestId: string): Live | undefined {
    for (const live of this.live.values()) {
      if (live.row.sessionId === sessionId && live.row.hostRequestId === requestId) return live;
    }
    return undefined;
  }

  private ofSession(sessionId: string): Live[] {
    return [...this.live.values()].filter((live) => live.row.sessionId === sessionId);
  }

  private summary(row: AttentionRow): AttentionSummary {
    return {
      id: row.id,
      sessionId: row.sessionId,
      projectId: row.projectId,
      agentId: row.agentId,
      kind: row.kind,
      toolName: row.toolName,
      toolUseId: row.toolUseId,
      state: row.state,
      channel: row.channel,
      answerable: row.state === "open" && row.channel !== "none",
      answerAt: null,
      openedAt: toTime(row.openedAt),
      resolvedAt: row.resolvedAt === null ? null : toTime(row.resolvedAt),
      resolvedBy: row.resolvedBy,
      decision: row.decision,
      deviceName: row.deviceId === null ? null : this.options.deviceName(row.deviceId),
    };
  }
}
