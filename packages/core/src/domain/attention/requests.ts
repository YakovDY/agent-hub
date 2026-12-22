/**
 * The generic attention request store (AD-50, AD-51, AD-107): ids, the `open → answering →
 * resolved` compare-and-set that makes the first answer win, events, metrics, list/get, boot
 * reload and the reconcile settle. A provider plugs in as an `AttentionProducer`: it opens,
 * updates and resolves requests by its own `key` and delivers the answers; the calls mirror the
 * v2 `attention.open` / `attention.update` / `attention.resolved` events and the
 * `attention.answer` op (P4/P6 route the Claude producer through them).
 *
 * Lifecycle: `open → answered_in_hub | answered_elsewhere | gone`, with the internal
 * `answering` claim (never on the wire) between `open` and `answered_in_hub`:
 *
 * - `answer()` is synchronous up to the claim: unknown → 404; claimed → wait for that answer,
 *   then try again; not open → 409 `already_resolved`; invalid body → 400 (still open); then
 *   claim and await the delivery.
 * - A resolution that arrives while the request is claimed (a producer signal) is
 *   held: an ack ok wins over it; a failed delivery applies it (409); with none the request is
 *   open again (502).
 * - Every state move is one synchronous transaction; nothing is held across an await; events
 *   go out after the commit.
 *
 * Content rule (AD-18, AD-51): the display detail and the stored input live in memory and in
 * the store only while open; events and the snapshot carry summaries; logs carry ids, states,
 * codes and durations.
 *
 * Detail on demand (FB-83): a request may be opened without content. It is then asked of the
 * producer for one read or one answer and never kept, stored or logged. That read is the only
 * await before the claim, so `answer()` starts over after it: the checks and the claim stay one
 * synchronous step on the same open request.
 */
import {
  type Attention,
  type AttentionChannel,
  type AttentionDetail,
  type AttentionKind,
  type AttentionSummary,
  ErrorCodes,
  EventTypes,
  type ResolvedBy,
  toTime,
} from "@agent-hub/contract";
import { ulid } from "ulid";
import type { EventBus } from "../../events/bus.ts";
import type { Logger } from "../../log.ts";
import {
  type AttentionResolution,
  type AttentionRow,
  getAttention,
  getAttentionByToolUse,
  getResolvedAttentionByKey,
  insertAttention,
  listOpenAttention,
  listRecentAttention,
  releaseToolUse,
  reopenAttention,
  resolveAttention,
  type StoredInput,
  updateOpenAttention,
} from "../../store/attention.ts";
import { inTransaction } from "../../store/commands.ts";
import type { Db } from "../../store/db.ts";
import type { AnswerLedger } from "../metrics/answers.ts";
import type { Roster } from "../roster.ts";
import { checkAnswers } from "./answers.ts";

/** How the reconcile's poll went (the same three words as `ReconcilePoll`). */
export type ReconcilePoll = "ok" | "failed" | "skipped";

/** `state=recent` lists requests resolved in the last this many ms (`attentionRecentHours`). */
export const RECENT_MS = 24 * 3_600_000;

/** A resolution a signal asks for while the request is claimed (applied if the delivery fails). */
export interface Held {
  state: "gone" | "answered_elsewhere";
  resolvedBy: NonNullable<ResolvedBy>;
}

interface Claim {
  /** Resolves when the claiming answer finished (either way). */
  done: Promise<void>;
  held: Held | null;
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

export type AnswerAt = NonNullable<AttentionSummary["answerAt"]>;

/** What the producer's delivery of an answer came to (≈ the result of op `attention.answer`). */
export type DeliveryOutcome =
  | { kind: "ok" }
  | { kind: "gone"; code: string; resolvedBy: NonNullable<ResolvedBy> }
  | { kind: "failed"; why: string }
  /**
   * The plugin's own checks refused the answer (400 for a bad suggestion, 422 `not_answerable`
   * with its `answerAt`): nothing was delivered, the request stays open.
   */
  | { kind: "refused"; outcome: Extract<AnswerOutcome, { ok: false }> };

/** Delivers an answer through the provider's `attention.answer` op (vet and delivery in one). */
export type AttentionDelivery = (
  provider: string,
  key: string,
  input: AnswerInput,
  /** FB-49 P13: the plugin's `rev` of the request; null or absent: none was sent. */
  rev?: string | null,
) => Promise<DeliveryOutcome>;

/** What a read of an on-demand detail came to (≈ the result of op `attention.detail`). */
export type DetailOutcome =
  | { kind: "ok"; detail: AttentionDetail }
  /** The producer no longer holds this key with this `rev`. */
  | { kind: "gone" }
  | { kind: "failed"; why: string };

/** Reads an on-demand detail through the provider's `attention.detail` op. */
export type AttentionDetailRead = (
  provider: string,
  key: string,
  rev: string | null,
) => Promise<DetailOutcome>;

/** The plugin side of the store: the rules only a provider knows. */
export interface AttentionProducer {
  /** The provider id the store reaches `attention.answer` on. */
  readonly provider: string;
  /**
   * A delivery failed (the log was written) and the request is still open; `channel` is the
   * one it had when the answer was claimed.
   */
  deliveryFailed(key: string, failed: { channel: AttentionChannel; why: string }): void;
  /** FB-49 P13: the opaque `rev` the plugin opened this request with, echoed in its answer. */
  revOf?(row: AttentionRow): string | null;
  /** Where the user can still answer a request the hub cannot. */
  answerAt(row: AttentionRow): AnswerAt;
  /** The request left the store's memory: resolved (the hold is released here) or forgotten. */
  released(key: string, why: "resolved" | "forgotten", row: AttentionRow): void;
  /** A removed project: drop what the producer kept for it. */
  projectForgotten(projectId: string): void;
  /** A request reloaded at boot, at the reconcile: a verdict settles it, null leaves it. */
  settle(key: string, poll: ReconcilePoll): Held | null;
  /** The reconcile kept the request open: the producer re-classifies it. */
  reconciled(key: string): void;
  /**
   * FB-49 P12: a refusal before the claim (the plugin's own check of the answer against the
   * request it holds, e.g. a suggestion the detail did not offer); null lets the answer go on.
   */
  vet?(
    row: AttentionRow,
    detail: AttentionDetail,
    input: AnswerInput,
  ): Extract<AnswerOutcome, { ok: false }> | null;
  /** FB-49 P12: the plugin's own code (a key of its `texts`) for where a request can be answered. */
  answerAtCode?(row: AttentionRow): string | null;
}

/** ≈ `attention.open`: everything a new request needs; the store adds ids, time and `desk`. */
export interface AttentionOpenInput {
  /** The producer's own key for the request; the id the store knows it by may differ on reopen. */
  key: string;
  /**
   * FB-49 P12: the producer that opens it (a port bound by `connect` sets it); absent = the one
   * `attach` named. A tool-use id another request of the session holds is stored as null.
   */
  provider?: string;
  /** FB-49 P12: a resolved row of the same request to open again under its own id. */
  reopenId?: string;
  /** In-process only: an id the producer minted already (a v2 event never proposes one). */
  id?: string;
  sessionId: string;
  projectId: string;
  agentId: string | null;
  kind: AttentionKind;
  toolName: string;
  toolUseId: string | null;
  channel: AttentionChannel;
  /** Producer columns stored and passed through opaquely. */
  match: { promptId: string | null; inputSha256: string | null; hostRequestId: string | null };
  /** Null (with `stored`): the detail is asked of the producer when needed, never stored. */
  detail: AttentionDetail | null;
  stored: StoredInput | null;
  /** The producer's label for the request; the metrics channel when the row has none. */
  source: string;
  /** Appended to `attention_opened` after id, sessionId, kind, toolName and channel. */
  logFields: Record<string, unknown>;
}

/** A row reloaded at boot, for the producer to adopt. */
export interface LoadedAttention {
  row: AttentionRow;
  detail: AttentionDetail | null;
  stored: StoredInput | null;
}

/** What the API and the roster read: the whole generic surface. */
export interface AttentionService {
  answer(input: AnswerInput): Promise<AnswerOutcome>;
  list(state: "open" | "recent", limit: number): AttentionSummary[];
  get(id: string): Attention | null;
  /** `get`, with an on-demand detail asked of the producer; `unavailable` when it did not come. */
  read(id: string): Promise<Attention | "unavailable" | null>;
  openSummaries(): AttentionSummary[];
  forgetProject(projectId: string): void;
  count(sessionId: string): number;
  reconcile(trigger: string, poll: ReconcilePoll): void;
}

export interface AttentionRequestsOptions {
  db: Db;
  bus: EventBus;
  log: Logger;
  roster: { wireIfInRoster: Roster["wireIfInRoster"] };
  /** At least one paired interface is connected now (AD-59 `desk`). */
  desk: () => boolean;
  /** The name of a paired device, or null once it was revoked. */
  deviceName: (deviceId: string) => string | null;
  now?: () => number;
  newId?: () => string;
  /** How an answer reaches the producer's plugin (`attention.answer`); required to answer. */
  deliver?: AttentionDelivery;
  /** How an on-demand detail is read (`attention.detail`); such a request needs it. */
  readDetail?: AttentionDetailRead;
  /** The answer metrics' writer (AD-59); absent in tests that read none. */
  answers?: Pick<AnswerLedger, "attention"> & Partial<Pick<AnswerLedger, "attentionWait">>;
}

/**
 * FB-49 P12: the store as one producer sees it: the same methods as the store's key-taking ones,
 * bound to the provider that `connect` named.
 */
export interface AttentionPort {
  readonly provider: string;
  open(input: Omit<AttentionOpenInput, "provider">): string;
  setChannel(key: string, channel: AttentionChannel): void;
  /** Publishes `attention.updated` for the request as it is now (the producer's own text moved). */
  refresh(key: string): void;
  resolve(key: string, held: Held): void;
  /** The plugin still holds the request: a resolution held by an answer in flight is dropped. */
  reaffirm(key: string): void;
  row(key: string): AttentionRow | undefined;
  detail(key: string): AttentionDetail | undefined;
  claimed(key: string): boolean;
  keys(): string[];
  ofSession(sessionId: string): string[];
  /** A resolved row of the session to reopen: same content hash, by plugin key or else by tool call. */
  reopenCandidate(
    sessionId: string,
    key: string,
    inputSha256: string,
    toolUseId: string | null,
  ): AttentionRow | null;
}

/** An open request in memory. */
interface Req {
  provider: string;
  key: string;
  row: AttentionRow;
  /** Null for a request whose detail is on demand. */
  detail: AttentionDetail | null;
  claim: Claim | null;
  source: string;
  /** Loaded from the store at boot and not yet settled by the reconcile. */
  reloaded: boolean;
  /** FB-83: its machine was out of reach meanwhile, so the wait seen here is not the real one. */
  gap?: boolean;
}

export function failure(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): AnswerOutcome {
  return details
    ? { ok: false, status, code, message, details }
    : { ok: false, status, code, message };
}

/** `answerAtCode` of a request whose machine is out of reach (FB-83). */
export const MACHINE_OFFLINE = "machine_offline";

/** The producer said it no longer holds a request whose detail was asked. */
const DETAIL_GONE: Held = { state: "gone", resolvedBy: "interrupt" };

/** A plugin's code as it is, or `other` for anything that could be text. */
const codeOnly = (code: string): string => (/^[\w.-]{1,64}$/.test(code) ? code : "other");

/**
 * The delivery of an on-demand request without the plugin's own words: they may quote what the
 * hub must not keep, and the outcome is logged and stored with its command.
 */
function withoutText(outcome: DeliveryOutcome): DeliveryOutcome {
  if (outcome.kind === "failed") return { kind: "failed", why: codeOnly(outcome.why) };
  if (outcome.kind === "gone") return { ...outcome, code: codeOnly(outcome.code) };
  if (outcome.kind !== "refused") return outcome;
  const { status, code, details } = outcome.outcome;
  const kept = Object.fromEntries(
    ["answerAt", "answerAtCode"].flatMap((name) => {
      const value = details?.[name];
      return typeof value === "string" ? [[name, codeOnly(value)]] : [];
    }),
  );
  return {
    kind: "refused",
    outcome: {
      ok: false,
      status,
      code,
      message: "The provider refused the answer.",
      ...(Object.keys(kept).length > 0 ? { details: kept } : {}),
    },
  };
}

/** The replay of one request of a session host: its content is what it was. */
function sameHostRequest(earlier: AttentionRow, row: AttentionRow): boolean {
  return earlier.hostRequestId !== null && earlier.hostRequestId === row.hostRequestId;
}

function storeFailed(log: Logger, id: string, error: unknown): void {
  log.error("attention_store_failed", {
    id,
    code: String((error as { code?: unknown }).code ?? "unknown"),
  });
}

export class AttentionRequests implements AttentionService {
  private readonly options: AttentionRequestsOptions;
  private readonly now: () => number;
  private readonly newId: () => string;
  /** Open requests by `att_` id (insertion order = open order). */
  private readonly byId = new Map<string, Req>();
  /** `provider NUL key` → the id the store knows the request by. */
  private readonly byKey = new Map<string, string>();
  private producer: AttentionProducer | null = null;
  /** FB-49 P12: the producers `connect` added, by provider id. */
  private readonly others = new Map<string, AttentionProducer>();

  constructor(options: AttentionRequestsOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => `att_${ulid()}`);
  }

  /**
   * The in-process producer (Claude's): the key-taking methods without a provider act for it.
   * One only; a plugin without a producer of its own is added with `connect`.
   */
  attach(producer: AttentionProducer): void {
    if (this.producer !== null) throw new Error("attention producer already attached");
    this.producer = producer;
  }

  /** FB-49 P12: adds the producer of another provider and returns its port. */
  connect(producer: AttentionProducer): AttentionPort {
    const { provider } = producer;
    if (this.others.has(provider) || this.producer?.provider === provider) {
      throw new Error("attention producer already connected");
    }
    this.others.set(provider, producer);
    return {
      provider,
      open: (input) => this.open({ ...input, provider }),
      setChannel: (key, channel) =>
        this.reqOf(provider, key) && this.setChannelOf(provider, key, channel),
      refresh: (key) => {
        const req = this.reqOf(provider, key);
        if (req)
          this.options.bus.publish(EventTypes.attentionUpdated, {
            attention: this.summary(req.row),
          });
      },
      resolve: (key, held) => {
        const req = this.reqOf(provider, key);
        if (req) this.resolveOrHold(req, held);
      },
      reaffirm: (key) => {
        const claim = this.reqOf(provider, key)?.claim;
        if (claim) claim.held = null;
      },
      row: (key) => this.reqOf(provider, key)?.row,
      detail: (key) => this.reqOf(provider, key)?.detail ?? undefined,
      claimed: (key) => (this.reqOf(provider, key)?.claim ?? null) !== null,
      keys: () => this.keysOf(provider),
      ofSession: (sessionId) => this.keysOf(provider, sessionId),
      reopenCandidate: (sessionId, key, sha, toolUseId) =>
        this.reopenCandidate(sessionId, key, sha, toolUseId),
    };
  }

  private reopenCandidate(
    sessionId: string,
    key: string,
    inputSha256: string,
    toolUseId: string | null,
  ): AttentionRow | null {
    try {
      const same = getResolvedAttentionByKey(this.options.db, sessionId, key, inputSha256);
      if (same) return same;
      const byTool = getAttentionByToolUse(this.options.db, sessionId, toolUseId);
      // Other content is another request: an answer to the old card must never reach it.
      return byTool && byTool.state !== "open" && byTool.inputSha256 === inputSha256
        ? byTool
        : null;
    } catch (error) {
      storeFailed(this.options.log, "-", error);
      return null;
    }
  }

  private producerOf(provider: string): AttentionProducer | null {
    if (this.producer !== null && this.producer.provider === provider) return this.producer;
    return this.others.get(provider) ?? null;
  }

  /** The provider the key-taking methods without one act for. */
  private defaultProvider(): string {
    return this.producer?.provider ?? "";
  }

  private indexKey(provider: string, key: string): string {
    return `${provider}\u0000${key}`;
  }

  private keysOf(provider: string, sessionId?: string): string[] {
    return [...this.byId.values()]
      .filter(
        (req) =>
          req.provider === provider && (sessionId === undefined || req.row.sessionId === sessionId),
      )
      .map((req) => req.key);
  }

  // --- reads for the producer ------------------------------------------------------------

  private reqOf(provider: string, key: string): Req | undefined {
    const id = this.byKey.get(this.indexKey(provider, key));
    return id === undefined ? undefined : this.byId.get(id);
  }

  private req(key: string): Req | undefined {
    return this.reqOf(this.defaultProvider(), key);
  }

  row(key: string): AttentionRow | undefined {
    return this.req(key)?.row;
  }

  detail(key: string): AttentionDetail | undefined {
    return this.req(key)?.detail ?? undefined;
  }

  /** An answer is in flight for the request. */
  claimed(key: string): boolean {
    return (this.req(key)?.claim ?? null) !== null;
  }

  isReloaded(key: string): boolean {
    return this.req(key)?.reloaded === true;
  }

  /** Keys of the attached producer's open requests, oldest opened first. */
  keys(): string[] {
    return this.keysOf(this.defaultProvider());
  }

  /** Keys of a session's open requests of the attached producer, in open order. */
  ofSession(sessionId: string): string[] {
    return this.keysOf(this.defaultProvider(), sessionId);
  }

  // --- reads for the API -----------------------------------------------------------------

  /** Open requests of a session (`Session.attentionCount`); a claimed one still counts. */
  count(sessionId: string): number {
    let count = 0;
    for (const req of this.byId.values()) if (req.row.sessionId === sessionId) count += 1;
    return count;
  }

  /** Open requests, oldest first (`Snapshot.attention`). */
  openSummaries(): AttentionSummary[] {
    return [...this.byId.values()]
      .map((req) => req.row)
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
    const req = this.byId.get(id);
    if (req) return { summary: this.summary(req.row), detail: req.detail };
    const row = getAttention(this.options.db, id);
    return row ? { summary: this.summary(row), detail: null } : null;
  }

  /**
   * `GET /api/v1/attention/{id}` (FB-83): an open on-demand request asks its producer. What
   * comes back is returned only if the same request is still open, and is not kept.
   */
  async read(id: string): Promise<Attention | "unavailable" | null> {
    for (;;) {
      const req = this.byId.get(id);
      if (!req || req.detail !== null) return this.get(id);
      const got = await this.fetchDetail(req);
      if (this.byId.get(id) !== req) continue;
      // Replaced under its key while an answer holds it: the content is another request's.
      if (this.byKey.get(this.indexKey(req.provider, req.key)) !== id) return this.get(id);
      if (got.kind === "gone") {
        this.resolveOrHold(req, DETAIL_GONE);
        return this.get(id);
      }
      if (got.kind === "failed") return "unavailable";
      return { summary: this.summary(req.row), detail: got.detail };
    }
  }

  private async fetchDetail(req: Req): Promise<DetailOutcome> {
    const rev = this.producerOf(req.provider)?.revOf?.(req.row) ?? null;
    const started = this.now();
    let got: DetailOutcome;
    try {
      if (this.options.readDetail === undefined) throw new Error("no detail reader");
      got = await this.options.readDetail(req.provider, req.key, rev);
    } catch (error) {
      got = { kind: "failed", why: error instanceof Error ? error.name : "error" };
    }
    if (got.kind === "failed") {
      this.options.log.warn("attention_detail_failed", {
        id: req.row.id,
        sessionId: req.row.sessionId,
        why: codeOnly(got.why),
        ms: this.now() - started,
      });
    }
    return got;
  }

  /**
   * A removed project's rows went with it (cascade): its open requests leave memory without
   * events (clients drop them on `project.removed`). An answer in flight still finishes.
   */
  forgetProject(projectId: string): void {
    for (const [id, req] of this.byId) {
      if (req.row.projectId !== projectId) continue;
      this.byId.delete(id);
      this.byKey.delete(this.indexKey(req.provider, req.key));
      this.producerOf(req.provider)?.released(req.key, "forgotten", req.row);
    }
    this.producer?.projectForgotten(projectId);
    for (const producer of this.others.values()) producer.projectForgotten(projectId);
  }

  // --- boot and reconcile -----------------------------------------------------------------

  /**
   * Boot (before any host link and the reconcile's first poll, AD-56): rows a previous run left
   * open come back into memory with their stored input, nothing is emitted and nothing is
   * sent. `adopt` lets the producer take its own state for each (keyed by the row id) and name
   * the row's source.
   */
  boot(adopt: (loaded: LoadedAttention) => string): number {
    const rows = listOpenAttention(this.options.db);
    for (const { row, detail, stored } of rows) {
      const source = adopt({ row, detail, stored });
      this.byId.set(row.id, {
        provider: this.defaultProvider(),
        key: row.id,
        row,
        detail: detail ?? {
          title: null,
          description: null,
          inputText: "",
          cut: false,
          questions: [],
          suggestions: [],
        },
        claim: null,
        source,
        reloaded: true,
      });
      this.byKey.set(this.indexKey(this.defaultProvider(), row.id), row.id);
    }
    if (rows.length > 0) this.options.log.info("attention_boot_reloaded", { count: rows.length });
    return rows.length;
  }

  /**
   * The reconcile's `attention` step (story 3.4): settles the rows loaded at boot by the
   * producer's verdict, then lets the producer re-classify every request. It sends nothing.
   */
  reconcile(_trigger: string, poll: ReconcilePoll): void {
    for (const req of [...this.byId.values()]) {
      if (this.byId.get(req.row.id) !== req) continue;
      const producer = this.producerOf(req.provider);
      if (req.reloaded) {
        req.reloaded = false;
        const verdict = producer?.settle(req.key, poll) ?? null;
        if (verdict !== null) {
          this.resolveOrHold(req, verdict);
          continue;
        }
      }
      producer?.reconciled(req.key);
    }
  }

  // --- answers ----------------------------------------------------------------------------

  /** `attention.answer` (AD-50 compare-and-set, AD-54 routing). */
  async answer(input: AnswerInput): Promise<AnswerOutcome> {
    /** An on-demand detail read for this answer: good for that one open request only. */
    let read: { req: Req; detail: AttentionDetail } | null = null;
    for (;;) {
      const req = this.byId.get(input.attentionId);
      if (!req) return this.notOpen(input.attentionId);
      if (req.claim) {
        // Another answer is in flight: its outcome decides; then compare again.
        await req.claim.done;
        continue;
      }
      if (req.row.channel === "none") {
        const code = this.producerOf(req.provider)?.answerAtCode?.(req.row) ?? null;
        return failure(422, ErrorCodes.notAnswerable, "The hub cannot answer this request.", {
          answerAt: this.answerAt(req.row),
          ...(code !== null ? { answerAtCode: code } : {}),
        });
      }
      if (req.row.kind !== "question" && input.answers !== undefined) {
        return failure(400, ErrorCodes.badRequest, "answers are only for questions.");
      }
      const detail = req.detail ?? (read?.req === req ? read.detail : null);
      if (detail === null) {
        const got = await this.fetchDetail(req);
        if (got.kind === "ok") read = { req, detail: got.detail };
        else if (this.byId.get(req.row.id) === req && req.claim === null) {
          if (got.kind === "failed") {
            return failure(503, ErrorCodes.channelFailed, "The request's detail did not come.");
          }
          this.resolveOrHold(req, DETAIL_GONE);
        }
        // Time passed: compare and check everything again before the claim.
        continue;
      }
      if (req.row.kind === "question") {
        if (input.behavior === "deny") {
          if (input.answers !== undefined) {
            return failure(400, ErrorCodes.badRequest, "A decline carries no answers.");
          }
        } else if (checkAnswers(detail.questions, input.answers) !== "ok") {
          return failure(
            400,
            ErrorCodes.invalidAnswers,
            "Answers must have exactly one non-empty entry per question.",
          );
        }
      }
      if (input.suggestionId !== undefined && input.behavior !== "allow") {
        return failure(400, ErrorCodes.badRequest, "A suggestion goes only with allow.");
      }
      const vetoed = this.producerOf(req.provider)?.vet?.(req.row, detail, input) ?? null;
      if (vetoed !== null) return vetoed;
      return this.claimAndSend(req, input);
    }
  }

  private async claimAndSend(req: Req, input: AnswerInput): Promise<AnswerOutcome> {
    const { log } = this.options;
    const { row } = req;
    let release = (): void => {};
    const claim: Claim = {
      done: new Promise<void>((resolve) => {
        release = resolve;
      }),
      held: null,
    };
    req.claim = claim;
    const started = this.now();
    let outcome: DeliveryOutcome;
    try {
      if (this.producerOf(req.provider) === null || this.options.deliver === undefined) {
        throw new Error("no producer");
      }
      const rev = this.producerOf(req.provider)?.revOf?.(row) ?? null;
      outcome = await this.options.deliver(req.provider, req.key, input, rev);
    } catch (error) {
      outcome = { kind: "failed", why: error instanceof Error ? error.name : "error" };
    }
    if (req.detail === null) outcome = withoutText(outcome);
    req.claim = null;
    try {
      const ms = this.now() - started;
      if (outcome.kind === "refused") {
        // The plugin's checks refused the answer: nothing was delivered. A resolution that came
        // while the claim was held applies now; the caller still gets the refusal.
        const held = claim.held;
        if (held !== null) {
          this.resolveNow(req, {
            state: held.state,
            resolvedAt: this.now(),
            resolvedBy: held.resolvedBy,
            decision: null,
            deviceId: null,
          });
        }
        return outcome.outcome;
      }
      if (outcome.kind === "ok") {
        const summary = this.resolveNow(req, {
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
          suggestion: input.suggestionId ?? null,
          ms,
        });
        return { ok: true, summary };
      }
      const held = claim.held;
      if (held !== null || outcome.kind === "gone") {
        const summary = this.resolveNow(req, {
          state: held?.state ?? "gone",
          resolvedAt: this.now(),
          resolvedBy:
            held?.resolvedBy ?? (outcome.kind === "gone" ? outcome.resolvedBy : "session_end"),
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
      if (this.byId.get(row.id) === req) {
        this.producerOf(req.provider)?.deliveryFailed(req.key, {
          channel: row.channel,
          why: outcome.why,
        });
      }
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

  // --- the producer's calls ----------------------------------------------------------------

  /**
   * ≈ `attention.open`: stores a new open request, keeps it in memory and announces it. The
   * producer registers its own state first (bus subscribers may call back synchronously).
   * Returns the request's id (a request its host replays reopens under its earlier id).
   */
  open(input: AttentionOpenInput): string {
    const { db, log } = this.options;
    const provider = input.provider ?? this.defaultProvider();
    const row: AttentionRow = {
      id: input.id ?? this.newId(),
      sessionId: input.sessionId,
      projectId: input.projectId,
      agentId: input.agentId,
      kind: input.kind,
      toolName: input.toolName,
      toolUseId: input.toolUseId,
      promptId: input.match.promptId,
      inputSha256: input.match.inputSha256,
      hostRequestId: input.match.hostRequestId,
      channel: input.channel,
      state: "open",
      openedAt: this.now(),
      resolvedAt: null,
      resolvedBy: null,
      decision: null,
      deviceId: null,
      desk: this.options.desk(),
    };
    try {
      inTransaction(db, () => {
        // A row already resolved (a reconcile, a session end or an earlier answer) opens again
        // under its own id when its host replays that very request.
        const earlier =
          input.reopenId !== undefined
            ? getAttention(db, input.reopenId)
            : getAttentionByToolUse(db, row.sessionId, row.toolUseId);
        if (input.provider !== undefined && input.reopenId === undefined && earlier) {
          // Another request of the session holds this tool call (open, or resolved with other
          // content): this one is a new request and carries none.
          row.toolUseId = null;
          insertAttention(db, row, input.detail, input.stored);
        } else if (earlier && input.reopenId === undefined && !sameHostRequest(earlier, row)) {
          // The same call asked again, maybe with other content: an id stands for one content (a
          // card of the old one may still be shown, here or on another hub), so it gets its own.
          if (earlier.state === "open") row.toolUseId = null;
          else releaseToolUse(db, earlier.id);
          insertAttention(db, row, input.detail, input.stored);
        } else if (earlier) {
          row.id = earlier.id;
          // `reopenAttention` keeps the stored tool-use id.
          row.toolUseId = earlier.toolUseId;
          reopenAttention(db, row, input.detail, input.stored);
        } else {
          insertAttention(db, row, input.detail, input.stored);
        }
      });
    } catch (error) {
      // Memory (and so the snapshot) still holds it: the user can answer it.
      storeFailed(log, row.id, error);
    }
    this.byId.set(row.id, {
      provider,
      key: input.key,
      row,
      detail: input.detail,
      claim: null,
      source: input.source,
      reloaded: false,
    });
    this.byKey.set(this.indexKey(provider, input.key), row.id);
    log.info("attention_opened", {
      id: row.id,
      sessionId: row.sessionId,
      kind: row.kind,
      toolName: row.toolName,
      channel: row.channel,
      ...input.logFields,
    });
    this.options.bus.publish(EventTypes.attentionOpened, { attention: this.summary(row) });
    this.countChanged(row.sessionId, row.openedAt);
    return row.id;
  }

  /**
   * ≈ `attention.update` (a late match gives an open unmatched request its `toolUseId`). False when the key is unknown or the store refused it (the unique
   * `(session, tool_use_id)`), which leaves the request unmatched.
   */
  update(key: string, patch: { toolUseId: string }): boolean {
    const req = this.req(key);
    if (!req) return false;
    const { db, log, bus } = this.options;
    let updated = false;
    try {
      updated = inTransaction(db, () =>
        updateOpenAttention(db, req.row.id, { toolUseId: patch.toolUseId }),
      );
    } catch (error) {
      storeFailed(log, req.row.id, error);
    }
    if (!updated) return false;
    req.row = { ...req.row, toolUseId: patch.toolUseId };
    log.info("attention_matched", { id: req.row.id, sessionId: req.row.sessionId });
    bus.publish(EventTypes.attentionUpdated, { attention: this.summary(req.row) });
    return true;
  }

  /** Moves the request's channel (store, log, `attention.updated`). */
  setChannel(key: string, channel: AttentionChannel): void {
    this.setChannelOf(this.defaultProvider(), key, channel);
  }

  private setChannelOf(provider: string, key: string, channel: AttentionChannel): void {
    const req = this.reqOf(provider, key);
    if (!req) return;
    const { db, log, bus } = this.options;
    req.row = { ...req.row, channel };
    if (
      channel === "none" &&
      this.producerOf(provider)?.answerAtCode?.(req.row) === MACHINE_OFFLINE
    ) {
      req.gap = true;
    }
    try {
      inTransaction(db, () => updateOpenAttention(db, req.row.id, { channel }));
    } catch (error) {
      storeFailed(log, req.row.id, error);
    }
    log.info("attention_channel_changed", { id: req.row.id, channel });
    bus.publish(EventTypes.attentionUpdated, { attention: this.summary(req.row) });
  }

  /**
   * ≈ `attention.resolved`: resolves now, or holds the resolution while an answer is in
   * flight (first held wins). An unknown key is a no-op.
   */
  resolve(key: string, held: Held): void {
    const req = this.req(key);
    if (req) this.resolveOrHold(req, held);
  }

  private resolveOrHold(req: Req, held: Held): void {
    if (req.claim) {
      req.claim.held ??= held;
      return;
    }
    this.resolveNow(req, {
      state: held.state,
      resolvedAt: this.now(),
      resolvedBy: held.resolvedBy,
      decision: null,
      deviceId: null,
    });
  }

  /** Leaves `open`: one transaction (detail nulled), memory dropped, then the events. */
  private resolveNow(req: Req, resolution: AttentionResolution): AttentionSummary {
    const { db, log, bus } = this.options;
    const { row } = req;
    this.byId.delete(row.id);
    const indexKey = this.indexKey(req.provider, req.key);
    if (this.byKey.get(indexKey) === row.id) this.byKey.delete(indexKey);
    this.producerOf(req.provider)?.released(req.key, "resolved", row);
    try {
      inTransaction(db, () => resolveAttention(db, row.id, resolution));
    } catch (error) {
      storeFailed(log, row.id, error);
    }
    if (resolution.state === "answered_in_hub" || resolution.state === "answered_elsewhere") {
      this.options.answers?.attention({
        kind: row.kind,
        origin: resolution.state === "answered_in_hub" ? "hub" : "elsewhere",
        channel: row.channel !== "none" ? row.channel : req.source,
        sessionId: row.sessionId,
        projectId: row.projectId,
        at: resolution.resolvedAt,
        deviceId: resolution.deviceId,
      });
      this.options.answers?.attentionWait?.({
        sessionId: row.sessionId,
        projectId: row.projectId,
        openedAt: row.openedAt,
        resolvedAt: resolution.resolvedAt,
        origin: resolution.state === "answered_in_hub" ? "hub" : "elsewhere",
        deviceId: resolution.deviceId,
        censored: req.gap === true,
      });
    }
    const resolved: AttentionRow = { ...row, ...resolution };
    req.row = resolved;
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

  private answerAt(row: AttentionRow): AnswerAt {
    return this.producerOf(this.providerOfRow(row))?.answerAt(row) ?? "terminal";
  }

  /** The provider of an open request's row (a resolved row reads as the attached producer's). */
  private providerOfRow(row: AttentionRow): string {
    return this.byId.get(row.id)?.provider ?? this.defaultProvider();
  }

  private summary(row: AttentionRow): AttentionSummary {
    const open = row.state === "open" && row.channel === "none";
    const code = open
      ? (this.producerOf(this.providerOfRow(row))?.answerAtCode?.(row) ?? null)
      : null;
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
      answerAt: open ? this.answerAt(row) : null,
      ...(code !== null ? { answerAtCode: code } : {}),
      openedAt: toTime(row.openedAt),
      resolvedAt: row.resolvedAt === null ? null : toTime(row.resolvedAt),
      resolvedBy: row.resolvedBy,
      decision: row.decision,
      deviceName: row.deviceId === null ? null : this.options.deviceName(row.deviceId),
    };
  }
}
