/**
 * The attention domain (AD-50, AD-51): every attention request, its lifecycle and the
 * compare-and-set that makes the first answer win. E03 story 1 feeds it from host frames only
 * (`permission.request`, `permission.closed`, `ready.pending`, HL4) and answers through the
 * host channel (AD-54).
 *
 * Lifecycle: `open → answered_in_hub | answered_elsewhere | gone`, with the internal
 * `answering` claim (never on the wire) between `open` and `answered_in_hub`. Story 3.2 adds
 * the hook producer (a held `PermissionRequest`, matched to its `PreToolUse` by input hash,
 * AD-50), the answered-elsewhere signals (AD-53), poll-only requests and `answerAt`:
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
  type AttentionChannel,
  type AttentionDetail,
  type AttentionSummary,
  ErrorCodes,
  EventTypes,
  type ResolvedBy,
  toTime,
} from "@agent-hub/contract";
import type { PermissionClosedFrame, PermissionRequestFrame } from "@agent-hub/contract/host";
import { ulid } from "ulid";
import type { AnswerLedger } from "../../../domain/metrics/answers.ts";
import type { Roster } from "../../../domain/roster.ts";
import type { EventBus } from "../../../events/bus.ts";
import type { Logger } from "../../../log.ts";
import type { ReconcilePoll } from "../../../reconcile.ts";
import {
  type AttentionResolution,
  type AttentionRow,
  getAttention,
  getAttentionByToolUse,
  insertAttention,
  listOpenAttention,
  listRecentAttention,
  reopenAttention,
  resolveAttention,
  updateOpenAttention,
} from "../../../store/attention.ts";
import { inTransaction } from "../../../store/commands.ts";
import type { Db } from "../../../store/db.ts";
import type { ChannelOutcome, Responder } from "../control/approval-responder.ts";
import type { PluginRoute } from "../control/message-router.ts";
import type { HeldHooks } from "../hook-ingress/held.ts";
import type { PermissionContent } from "../hook-ingress/ingress.ts";
import { type ClaudeEntry, mapStatus } from "../sessions.ts";
import type { HookSignal, HostSignal, PollSignal, Signal } from "../signals.ts";
import { inputText } from "./input-text.ts";
import { type CallKey, type Candidate, Candidates, sameCall } from "./matching.ts";
import { answeredInput, checkAnswers, parseQuestions } from "./questions.ts";
import { answerToolVersionOk } from "./route-pin.ts";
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
  /** Who raised it: the session host, a held hook, or a poll that saw a wait (AD-50). */
  source: "host" | "hook" | "poll";
  /** The held connection (`HeldHooks` id) while it is open; null once closed or released. */
  holdId: string | null;
  /** Monotonic time (signal clock) the request opened; the poll rule of AD-53 counts from it. */
  openedMono: number;
  /** Monotonic time the held connection closed while the request was open (AD-53 rule 4). */
  closedMono: number | null;
  /**
   * Loaded from the store at boot and not yet settled by the reconcile's `attention` step
   * (story 3.4): the poll rules and the liveness check leave it alone until then.
   */
  reloaded: boolean;
  /** A route answer failed (not busy, not gone): the request stays `none` for good (AD-56). */
  routeFailed: boolean;
  /** The raw input is known (false for a row written before migration 0011). */
  inputKnown: boolean;
}

/** A held `PermissionRequest` not yet opened: it waits up to `matchWaitMs` for its `PreToolUse`. */
interface PendingRequest {
  id: string;
  sessionId: string;
  projectId: string;
  key: CallKey;
  holdId: string | null;
  /** The tool input and raw suggestions: memory only, dropped when it opens or is dropped. */
  input: Record<string, unknown>;
  suggestions: unknown[] | null;
  openedMono: number;
  closedMono: number | null;
  timer: ReturnType<typeof setTimeout> | null;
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
  /** `entry` comes from Claude's sessions (it reads `lastStateHookMono`), the wire form from the store. */
  roster: {
    entry(sessionId: string): ClaudeEntry | undefined;
    wireIfInRoster: Roster["wireIfInRoster"];
  };
  responder: Responder;
  /** At least one paired interface is connected now (AD-59 `desk`). */
  desk: () => boolean;
  /** The name of a paired device, or null once it was revoked. */
  deviceName: (deviceId: string) => string | null;
  now?: () => number;
  newId?: () => string;
  /** The held hook connections (story 3.2); absent in tests that hold none. */
  held?: Pick<HeldHooks, "release">;
  /** `attentionMatchWaitMs` (500). */
  matchWaitMs?: number;
  /** `hookGraceMs` (1000): a poll counts as evidence only this long after a hook. */
  hookGraceMs?: number;
  /** Brings the next poll forward (the poller's `requestSoon`). */
  pollSoon?: () => void;
  /**
   * A monotonic clock on the signals' scale (`performance.now`). Default: the latest `mono` any
   * signal carried (tests stamp their own).
   */
  mono?: () => number;
  /**
   * Hold terminal sessions' prompts too (default true). False is the D2 variant of the story
   * plan: only plugin-held and background sessions are held, terminal ones are released at once.
   */
  holdTerminal?: boolean;
  /** The plugin control route of a plugin-held session, from the last registry signal. */
  routeOf?: (sessionId: string) => PluginRoute | undefined;
  /** The answer metrics' writer (AD-59); absent in tests that read none. */
  answers?: Pick<AnswerLedger, "attention"> & Partial<Pick<AnswerLedger, "attentionWait">>;
  /** `pluginAnswerFallback`: released PhpStorm prompts may use route `answer_tool` (AD-56). */
  pluginAnswerFallback?: boolean;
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
  /** Held `PermissionRequest`s not yet opened: waiting for their `PreToolUse` (AD-50). */
  private readonly pending = new Map<string, PendingRequest>();
  private readonly candidates = new Candidates();
  /** Set by `stop()`: no new hold is taken afterwards (shutdown released them all). */
  private stopped = false;
  /** The latest `mono` any signal carried (the default clock of `mono`). */
  private lastMono = Number.NEGATIVE_INFINITY;
  /** Per session: `mono` of its latest resolution (a poll that started before it proves nothing). */
  private readonly resolvedMono = new Map<string, number>();

  constructor(options: AttentionDomainOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => `att_${ulid()}`);
  }

  /** Shutdown: pending matches stop waiting (their connections are released by the caller). */
  stop(): void {
    this.stopped = true;
    for (const pending of this.pending.values()) if (pending.timer) clearTimeout(pending.timer);
    this.pending.clear();
  }

  private monoNow(): number {
    return this.options.mono ? this.options.mono() : this.lastMono;
  }

  private noteMono(mono: number): void {
    if (mono > this.lastMono) this.lastMono = mono;
  }

  /**
   * Boot (before any host link and the reconcile's first poll, story 3.4, AD-56): rows a
   * previous core run left open come back into memory with their stored input, nothing is
   * emitted and nothing is sent. The reconcile's `attention` step then settles them.
   */
  boot(): number {
    const rows = listOpenAttention(this.options.db);
    const bootMono = this.monoNow();
    for (const { row, detail, stored } of rows) {
      const raw = stored?.suggestions ?? null;
      const source: Live["source"] =
        row.hostRequestId !== null
          ? "host"
          : row.inputSha256 !== null || row.promptId !== null
            ? "hook"
            : "poll";
      this.live.set(row.id, {
        row,
        detail: detail ?? {
          title: null,
          description: null,
          inputText: "",
          cut: false,
          questions: [],
          suggestions: [],
        },
        input: stored?.input ?? {},
        offered: sessionSuggestions(raw),
        claim: null,
        source,
        holdId: null,
        openedMono: Number.NEGATIVE_INFINITY,
        closedMono: bootMono,
        reloaded: true,
        routeFailed: false,
        inputKnown: stored !== null,
      });
    }
    if (rows.length > 0) this.options.log.info("attention_boot_reloaded", { count: rows.length });
    return rows.length;
  }

  /**
   * The reconcile's `attention` step (story 3.4; runs after the hosts replayed `ready.pending`):
   * settles the rows loaded at boot, then re-classifies every non-host request's channel (AD-56).
   * A reloaded row whose session is not live is `gone`; with a good poll, one whose session no
   * longer waits for it was `answered_elsewhere`; both by `reconcile`. It sends nothing (INV-6).
   */
  reconcile(_trigger: string, poll: ReconcilePoll): void {
    for (const live of [...this.live.values()]) {
      if (this.live.get(live.row.id) !== live) continue;
      if (live.reloaded) {
        live.reloaded = false;
        const record = this.options.roster.entry(live.row.sessionId)?.record;
        if (!record?.live || record.state === "asleep" || record.state === "ended") {
          this.options.log.info("attention_session_gone", {
            id: live.row.id,
            known: record !== undefined,
            live: record?.live ?? null,
            state: record?.state ?? null,
          });
          this.resolveOrHold(live, { state: "gone", resolvedBy: "reconcile" });
          continue;
        }
        if (
          live.source !== "host" &&
          poll === "ok" &&
          (record.state !== "waiting" || !this.explains(live, record.waitingFor))
        ) {
          this.resolveOrHold(live, { state: "answered_elsewhere", resolvedBy: "reconcile" });
          continue;
        }
      }
      this.classify(live);
    }
  }

  /** Open requests of a session (`Session.attentionCount`); a claimed one still counts. */
  count(sessionId: string): number {
    let count = 0;
    for (const live of this.live.values()) if (live.row.sessionId === sessionId) count += 1;
    return count;
  }

  /**
   * Row P5′ (AD-55): the session has an open question of the host or a held hook (a pending
   * one still matching its `PreToolUse` counts). A poll-only question does not: it has no
   * questions and keeps the poll's `input needed`.
   */
  hasOpenQuestion(sessionId: string): boolean {
    for (const live of this.live.values()) {
      if (
        live.row.sessionId === sessionId &&
        live.row.kind === "question" &&
        live.source !== "poll"
      ) {
        return true;
      }
    }
    for (const pending of this.pending.values()) {
      if (pending.sessionId === sessionId && pending.key.toolName === "AskUserQuestion") {
        return true;
      }
    }
    return false;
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
      if (live.row.projectId !== projectId) continue;
      this.live.delete(id);
      if (live.holdId !== null) this.options.held?.release(live.holdId);
    }
    for (const [id, pending] of this.pending) {
      if (pending.projectId !== projectId) continue;
      this.dropPending(id);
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
      if (live.row.channel === "none") {
        return failure(422, ErrorCodes.notAnswerable, "The hub cannot answer this request.", {
          answerAt: this.answerAt(live.row),
        });
      }
      if (live.row.kind !== "question" && input.answers !== undefined) {
        return failure(400, ErrorCodes.badRequest, "answers are only for questions.");
      }
      if (live.row.kind === "question") {
        if (input.behavior === "deny") {
          if (input.answers !== undefined) {
            return failure(400, ErrorCodes.badRequest, "A decline carries no answers.");
          }
        } else if (checkAnswers(live.detail.questions, input.answers) !== "ok") {
          return failure(
            400,
            ErrorCodes.invalidAnswers,
            "Answers must have exactly one non-empty entry per question.",
          );
        }
      }
      let suggestion: OfferedSuggestion | null = null;
      if (input.suggestionId !== undefined) {
        if (input.behavior !== "allow") {
          return failure(400, ErrorCodes.badRequest, "A suggestion goes only with allow.");
        }
        if (live.row.channel === "route") {
          return failure(400, ErrorCodes.badRequest, "A plugin-route answer takes no suggestion.");
        }
        suggestion = live.offered.find((o) => o.suggestionId === input.suggestionId) ?? null;
        if (suggestion === null) {
          return failure(400, ErrorCodes.badRequest, "This request offers no such suggestion.");
        }
      }
      if (live.row.channel === "route" && !this.routeEligible(live.row, live)) {
        // The pins no longer hold: show where to answer instead of calling the route.
        this.classify(live);
        return failure(422, ErrorCodes.notAnswerable, "The hub cannot answer this request.", {
          answerAt: this.answerAt(live.row),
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
          holdId: live.holdId,
          toolUseId: row.toolUseId,
          pid: this.options.roster.entry(row.sessionId)?.record.pid ?? null,
          input:
            input.behavior === "allow" && live.row.kind === "question" && input.answers
              ? answeredInput(live.input, input.answers)
              : live.input,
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
          // A route 404 means the plugin no longer holds the call (answered or cancelled there):
          // the session usually lives, so it is not a session end.
          resolvedBy:
            held?.resolvedBy ??
            (outcome.kind === "gone" && outcome.code === "not_holding"
              ? "elsewhere"
              : "session_end"),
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
      if (row.channel === "route" && outcome.why !== "busy" && this.live.get(row.id) === live) {
        // The route failed for any reason but "busy": the request now shows where to answer, and
        // stays there (AD-56, `x-plugin-route-use`).
        live.routeFailed = true;
        this.setChannel(live, "none");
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

  // --- signals after the roster (AD-50, AD-53) ----------------------------------------------

  /**
   * Every signal, after the roster applied it (the sink's `afterApply`): host frames, hooks and
   * polls feed the producers and the answered-elsewhere rules; every signal re-checks that the
   * sessions with open requests are still live.
   */
  signal(signal: Signal): void {
    switch (signal.kind) {
      case "host":
        this.hostSignal(signal);
        break;
      case "hook":
        this.noteMono(signal.at.mono);
        this.hookSignal(signal);
        break;
      case "poll":
        this.noteMono(signal.endedAt.mono);
        this.pollSignal(signal);
        break;
      default:
        break;
    }
    this.liveness();
    // The holder or the route may have changed for a released request (AD-56): every signal
    // kind can move either, so released rows are re-classified after each one.
    for (const live of [...this.live.values()]) {
      if (live.source !== "host" && live.holdId === null && !live.reloaded) this.classify(live);
    }
  }

  /**
   * A `PermissionRequest` the ingress holds (the signal was applied to the roster already):
   * `hold` opens a request, matched to its `PreToolUse` now or within `matchWaitMs`;
   * `release` answers the hook 204 at once and opens nothing here.
   */
  holdPermission(
    signal: HookSignal,
    content: PermissionContent,
    holdId: string | null,
  ): "hold" | "release" {
    const { meta } = signal;
    const sessionId = meta.session_id;
    const entry = this.options.roster.entry(sessionId);
    const toolName = meta.tool_name ?? "unknown";
    const refuse = (reason: string): "release" => {
      this.options.log.info("hold_released", { sessionId, reason });
      return "release";
    };
    if (this.stopped) return "release";
    if (!entry) return refuse("unknown");
    const { holder, origin } = entry.record;
    if (holder === "host") return refuse("host");
    if (
      this.options.holdTerminal === false &&
      holder !== "plugin" &&
      origin !== "plugin" &&
      origin !== "background"
    ) {
      return refuse("terminal");
    }
    if (holdId === null) {
      // The ingress is at `maxHeld`: only a prompt that would be held is a refused hold.
      this.options.log.warn("hold_refused", { sessionId });
      return "release";
    }
    const pending: PendingRequest = {
      id: this.newId(),
      sessionId,
      projectId: entry.record.projectId,
      key: {
        agentId: meta.agent_id ?? null,
        promptId: meta.prompt_id ?? null,
        toolName,
        sha: content.toolInputSha256,
      },
      holdId,
      input: content.toolInput,
      suggestions: content.suggestions,
      openedMono: signal.at.mono,
      closedMono: null,
      timer: null,
    };
    this.pending.set(pending.id, pending);
    const candidate = this.candidates.find(sessionId, pending.key);
    if (candidate) {
      this.openHook(pending, candidate);
      return "hold";
    }
    pending.timer = setTimeout(() => this.openHook(pending, null), this.options.matchWaitMs ?? 500);
    pending.timer.unref();
    return "hold";
  }

  /** The held connection of `holdId` closed before the core settled it (AD-53 rule 4, AD-56). */
  connectionClosed(holdId: string): void {
    for (const pending of [...this.pending.values()]) {
      if (pending.holdId !== holdId) continue;
      pending.holdId = null;
      pending.closedMono = this.monoNow();
      // No answerer is left: open it now (channel none), matched when a `PreToolUse` is known.
      this.openHook(pending, this.candidates.find(pending.sessionId, pending.key) ?? null);
      this.options.pollSoon?.();
      return;
    }
    for (const live of this.live.values()) {
      if (live.holdId !== holdId) continue;
      live.holdId = null;
      live.closedMono = this.monoNow();
      if (live.row.channel === "hook") this.classify(live, true);
      this.options.pollSoon?.();
      return;
    }
  }

  /**
   * The channel of a non-host request by AD-56: `hook` while its connection is held, else
   * `route` when the plugin's `answer_tool` may answer it, else `none` (`answerAt` names where).
   * Publishes `attention.updated` when it changed. A request with an answer in flight is left
   * alone unless `force`.
   */
  private classify(live: Live, force = false): void {
    if (live.source === "host" || (live.claim && !force)) return;
    const channel: AttentionChannel =
      live.holdId !== null ? "hook" : this.routeEligible(live.row, live) ? "route" : "none";
    if (channel !== live.row.channel) this.setChannel(live, channel);
  }

  /**
   * Whether the plugin route may answer a released request: a plugin-held session whose route
   * is `ok`, lists `answer_tool` and names Swttch 0.39.x; the call's `toolUseId` and input are
   * known; `pluginAnswerFallback` is on; no route answer failed before. The adapter checks the
   * same pins again at send time. Anything else fails closed.
   */
  private routeEligible(
    row: Pick<AttentionRow, "sessionId" | "toolUseId">,
    flags: Pick<Live, "routeFailed" | "inputKnown">,
  ): boolean {
    if (this.options.pluginAnswerFallback !== true) return false;
    if (row.toolUseId === null || !flags.inputKnown || flags.routeFailed) return false;
    const record = this.options.roster.entry(row.sessionId)?.record;
    if (record?.holder !== "plugin") return false;
    const route = this.options.routeOf?.(row.sessionId);
    return (
      route?.state === "ok" &&
      route.actions.includes("answer_tool") &&
      answerToolVersionOk(route.version ?? null)
    );
  }

  private setChannel(live: Live, channel: AttentionChannel): void {
    const { db, log, bus } = this.options;
    live.row = { ...live.row, channel };
    try {
      inTransaction(db, () => updateOpenAttention(db, live.row.id, { channel }));
    } catch (error) {
      log.error("attention_store_failed", {
        id: live.row.id,
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
    log.info("attention_channel_changed", { id: live.row.id, channel });
    bus.publish(EventTypes.attentionUpdated, { attention: this.summary(live.row) });
  }

  private hookSignal(signal: HookSignal): void {
    const { meta, event } = signal;
    const sessionId = meta.session_id;
    const agentId = meta.agent_id ?? null;
    // Hooks of sessions the roster did not admit are not tracked (nothing could prune them).
    if (!this.options.roster.entry(sessionId)) return;
    switch (event) {
      case "PreToolUse":
        this.preToolUse(signal);
        break;
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionDenied":
        this.toolDone(signal);
        break;
      case "Stop":
      case "StopFailure":
        if (agentId === null) this.agentMoved(sessionId, null);
        break;
      case "SubagentStop":
        if (agentId !== null) this.agentMoved(sessionId, agentId);
        break;
      case "UserPromptSubmit":
        // FB-54: a task notification is the agent's own wake-up; it answers nothing.
        if (signal.background?.notification !== true) this.promptSubmitted(sessionId);
        break;
      case "SessionEnd":
        this.sessionEnded(sessionId);
        break;
      default:
        break;
    }
  }

  /** Non-host requests of an agent of a session. */
  private requestsOf(sessionId: string, agentId: string | null): Live[] {
    return this.ofSession(sessionId).filter(
      (live) => live.source !== "host" && live.row.agentId === agentId,
    );
  }

  private elsewhere(live: Live): void {
    this.resolveOrHold(live, { state: "answered_elsewhere", resolvedBy: "elsewhere" });
  }

  private preToolUse(signal: HookSignal): void {
    const { meta } = signal;
    const sessionId = meta.session_id;
    const toolUseId = meta.tool_use_id;
    const toolName = meta.tool_name;
    if (toolUseId === undefined || toolName === undefined) return;
    const key: CallKey = {
      agentId: meta.agent_id ?? null,
      promptId: meta.prompt_id ?? null,
      toolName,
      sha: signal.toolInputSha256 ?? null,
    };
    const candidate = { ...key, toolUseId, closed: false, matched: false, wall: signal.at.wall };
    this.candidates.add(sessionId, candidate);
    const stored = this.candidates.get(sessionId, toolUseId) ?? candidate;
    let matched: string | null = null;
    for (const pending of [...this.pending.values()]) {
      if (pending.sessionId !== sessionId || !sameCall(pending.key, key)) continue;
      matched = this.openHook(pending, stored);
      break;
    }
    if (!matched) {
      for (const live of this.requestsOf(sessionId, key.agentId)) {
        if (live.source !== "hook" || live.row.toolUseId !== null) continue;
        if (!sameCall(this.keyOf(live), key)) continue;
        this.matchLate(live, stored);
        matched = live.row.id;
        break;
      }
    }
    // AD-53 rule 2: another tool call of the same agent cannot start while it waits.
    for (const live of this.requestsOf(sessionId, key.agentId)) {
      if (live.row.id !== matched && live.row.toolUseId !== toolUseId) this.elsewhere(live);
    }
  }

  private toolDone(signal: HookSignal): void {
    const { meta, event } = signal;
    const sessionId = meta.session_id;
    const toolUseId = meta.tool_use_id;
    if (toolUseId !== undefined) {
      const candidate = this.candidates.get(sessionId, toolUseId);
      if (candidate) candidate.closed = true;
    }
    const interrupted = event === "PostToolUseFailure" && signal.subagent?.isInterrupt === true;
    const finished =
      toolUseId === undefined ? undefined : this.candidates.get(sessionId, toolUseId);
    for (const live of this.requestsOf(sessionId, meta.agent_id ?? null)) {
      if (live.row.toolUseId !== null && live.row.toolUseId === toolUseId && interrupted) {
        this.resolveOrHold(live, { state: "gone", resolvedBy: "interrupt" });
      } else if (live.row.toolUseId !== null && live.row.toolUseId === toolUseId) {
        this.elsewhere(live); // rule 1: its own id
      } else if (!finished || finished.wall > live.row.openedAt) {
        // Rule 2: another tool of the same agent finished. An older call (its `PreToolUse`
        // came before the request opened) finishing late proves nothing; an unknown one does.
        this.elsewhere(live);
      }
    }
  }

  /** `Stop`, `StopFailure` (main) or `SubagentStop`: the agent's turn moved on (rule 2). */
  private agentMoved(sessionId: string, agentId: string | null): void {
    for (const live of this.requestsOf(sessionId, agentId)) this.elsewhere(live);
    for (const [id, pending] of [...this.pending]) {
      if (pending.sessionId === sessionId && pending.key.agentId === agentId) this.dropPending(id);
    }
  }

  private promptSubmitted(sessionId: string): void {
    for (const live of this.ofSession(sessionId)) if (live.source !== "host") this.elsewhere(live);
    for (const [id, pending] of [...this.pending]) {
      if (pending.sessionId === sessionId) this.dropPending(id);
    }
  }

  private sessionEnded(sessionId: string): void {
    for (const live of this.ofSession(sessionId)) {
      if (live.source !== "host") {
        this.resolveOrHold(live, { state: "gone", resolvedBy: "session_end" });
      }
    }
    for (const [id, pending] of [...this.pending]) {
      if (pending.sessionId === sessionId) this.dropPending(id);
    }
    this.candidates.forget(sessionId);
  }

  /** A session that is not live or asleep keeps no hook or poll-only request (AD-53 gone). */
  private liveness(): void {
    if (this.live.size === 0) return;
    for (const live of [...this.live.values()]) {
      if (live.source === "host" || live.reloaded) continue;
      const record = this.options.roster.entry(live.row.sessionId)?.record;
      if (record?.live && record.state !== "asleep" && record.state !== "ended") continue;
      this.options.log.info("attention_session_gone", {
        id: live.row.id,
        known: record !== undefined,
        live: record?.live ?? null,
        state: record?.state ?? null,
      });
      this.resolveOrHold(live, { state: "gone", resolvedBy: "session_end" });
    }
  }

  /** The poll (AD-53 rules 3 and 4) and poll-only requests (AD-50, AD-55). */
  private pollSignal(signal: PollSignal): void {
    const rows = new Map<string, PollSignal["rows"][number]>();
    for (const row of signal.rows) if (row.sessionId) rows.set(row.sessionId, row);
    const grace = this.options.hookGraceMs ?? 1000;
    const started = signal.startedAt.mono;
    for (const live of [...this.live.values()]) {
      if (live.source === "host" || live.reloaded) continue;
      const row = rows.get(live.row.sessionId);
      const mapped = row ? mapStatus(row.status, row.waitingFor) : null;
      if (!mapped) continue;
      // FB-27: the hooks say the turn is over, so a poll-only `input needed` is the idle prompt.
      if (
        live.source === "poll" &&
        live.row.kind === "question" &&
        this.idlePrompt(live.row.sessionId, mapped)
      ) {
        this.resolveOrHold(live, { state: "gone", resolvedBy: "reconcile" });
        continue;
      }
      // A poll counts when it started after the connection closed (rule 4), after the grace
      // since the hook (rule 3), or strictly after the poll that opened a poll-only request.
      const since = live.closedMono ?? live.openedMono + (live.source === "poll" ? 0 : grace);
      const after =
        live.source === "poll" && live.closedMono === null ? started > since : started >= since;
      if (!after) continue;
      if (mapped.state !== "waiting" || !this.explains(live, mapped.waitingFor))
        this.elsewhere(live);
    }
    for (const [sessionId, row] of rows) {
      const mapped = mapStatus(row.status, row.waitingFor);
      if (mapped?.state !== "waiting") continue;
      const kind =
        mapped.waitingFor === "permission_prompt"
          ? "permission"
          : mapped.waitingFor === "input_needed" || mapped.waitingFor === "question"
            ? "question"
            : null;
      if (kind === null) continue;
      if (kind === "question" && this.idlePrompt(sessionId, mapped)) continue;
      const entry = this.options.roster.entry(sessionId);
      if (!entry?.record.live || entry.record.holder === "host") continue;
      if (entry.record.state === "asleep" || entry.record.state === "ended") continue;
      // The hooks of the last second may still explain the wait; a request resolved after this
      // poll started is not a new wait.
      if (started < entry.lastStateHookMono + grace) continue;
      if (started <= (this.resolvedMono.get(sessionId) ?? Number.NEGATIVE_INFINITY)) continue;
      if (this.hasRequest(sessionId, kind)) continue;
      this.openPollOnly(sessionId, kind, started);
    }
  }

  /** FB-27: the poll's `input needed` while the session's last main-agent hook ended its turn. */
  private idlePrompt(sessionId: string, mapped: { waitingFor: string | null }): boolean {
    const entry = this.options.roster.entry(sessionId);
    return (
      mapped.waitingFor === "input_needed" &&
      entry?.hookIdle === true &&
      entry.record.holder !== "host"
    );
  }

  /** Whether the poll's `waitingFor` is the wait this request stands for. */
  private explains(live: Live, waitingFor: string | null): boolean {
    const permission = waitingFor === "permission_prompt";
    const question = waitingFor === "input_needed" || waitingFor === "question";
    if (!permission && !question) return true; // an unknown label proves nothing
    return live.row.kind === "permission" ? permission : question;
  }

  private hasRequest(sessionId: string, kind: "permission" | "question"): boolean {
    for (const live of this.live.values()) {
      if (live.row.sessionId === sessionId && live.row.kind === kind) return true;
    }
    for (const pending of this.pending.values()) {
      if (pending.sessionId !== sessionId) continue;
      if ((pending.key.toolName === "AskUserQuestion") === (kind === "question")) return true;
    }
    return false;
  }

  private keyOf(live: Live): CallKey {
    return {
      agentId: live.row.agentId,
      promptId: live.row.promptId,
      toolName: live.row.toolName,
      sha: live.row.inputSha256,
    };
  }

  private dropPending(id: string): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.holdId !== null) this.options.held?.release(pending.holdId);
  }

  /** Opens the request of a held `PermissionRequest`, matched to `candidate` when known. */
  private openHook(pending: PendingRequest, candidate: Candidate | null): string | null {
    if (!this.pending.has(pending.id)) return null;
    this.pending.delete(pending.id);
    if (pending.timer) clearTimeout(pending.timer);
    const { db, roster } = this.options;
    const entry = roster.entry(pending.sessionId);
    if (!entry) {
      if (pending.holdId !== null) this.options.held?.release(pending.holdId);
      return null;
    }
    const { key } = pending;
    let toolUseId = candidate?.toolUseId ?? null;
    if (toolUseId !== null && candidate) candidate.matched = true;
    // A unique `(session, tool_use_id)` clash (a request of that call exists) stays unmatched.
    if (
      toolUseId !== null &&
      getAttentionByToolUse(db, pending.sessionId, toolUseId)?.state === "open"
    ) {
      toolUseId = null;
    }
    const offered = sessionSuggestions(pending.suggestions);
    const text = inputText(key.toolName, pending.input);
    const isQuestion = key.toolName === "AskUserQuestion";
    const detail: AttentionDetail = {
      title: null,
      description: null,
      inputText: text.text,
      cut: text.cut,
      questions: isQuestion ? parseQuestions(pending.input) : [],
      suggestions: offered.map(({ suggestionId, label, scope, subject }) => ({
        suggestionId,
        label,
        scope,
        subject,
      })),
    };
    const row: AttentionRow = {
      id: pending.id,
      sessionId: pending.sessionId,
      projectId: entry.record.projectId,
      agentId: key.agentId,
      kind: isQuestion ? "question" : "permission",
      toolName: key.toolName,
      toolUseId,
      promptId: key.promptId,
      inputSha256: key.sha,
      hostRequestId: null,
      channel:
        pending.holdId !== null
          ? "hook"
          : this.routeEligible(
                { sessionId: pending.sessionId, toolUseId },
                { routeFailed: false, inputKnown: true },
              )
            ? "route"
            : "none",
      state: "open",
      openedAt: this.now(),
      resolvedAt: null,
      resolvedBy: null,
      decision: null,
      deviceId: null,
      desk: this.options.desk(),
    };
    this.commitOpen(row, detail, pending.input, offered, pending.suggestions, {
      source: "hook",
      holdId: pending.holdId,
      openedMono: pending.openedMono,
      closedMono: pending.closedMono,
    });
    return pending.id;
  }

  /** Opens a poll-only request: the poll saw a wait no hook explains (`channel none`). */
  private openPollOnly(sessionId: string, kind: "permission" | "question", mono: number): void {
    const entry = this.options.roster.entry(sessionId);
    if (!entry) return;
    const toolName =
      kind === "question"
        ? "AskUserQuestion"
        : (this.candidates.lastToolName(sessionId) ?? "unknown");
    const detail: AttentionDetail = {
      title: null,
      description: null,
      inputText: "",
      cut: false,
      questions: [],
      suggestions: [],
    };
    const row: AttentionRow = {
      id: this.newId(),
      sessionId,
      projectId: entry.record.projectId,
      agentId: null,
      kind,
      toolName,
      toolUseId: null,
      promptId: null,
      inputSha256: null,
      hostRequestId: null,
      channel: "none",
      state: "open",
      openedAt: this.now(),
      resolvedAt: null,
      resolvedBy: null,
      decision: null,
      deviceId: null,
      desk: this.options.desk(),
    };
    this.commitOpen(row, detail, {}, [], null, {
      source: "poll",
      holdId: null,
      openedMono: mono,
      closedMono: null,
    });
  }

  /** A late `PreToolUse` gives an open unmatched request its `toolUseId` (AD-50). */
  private matchLate(live: Live, candidate: Candidate): void {
    const { db, log, bus } = this.options;
    let updated = false;
    try {
      updated = inTransaction(db, () =>
        updateOpenAttention(db, live.row.id, { toolUseId: candidate.toolUseId }),
      );
    } catch (error) {
      log.error("attention_store_failed", {
        id: live.row.id,
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
    // A refused update (the unique `(session, tool_use_id)`) leaves the request unmatched.
    if (!updated) return;
    candidate.matched = true;
    live.row = { ...live.row, toolUseId: candidate.toolUseId };
    log.info("attention_matched", { id: live.row.id, sessionId: live.row.sessionId });
    bus.publish(EventTypes.attentionUpdated, { attention: this.summary(live.row) });
    // The call's id may make a released request answerable through the route (AD-56).
    this.classify(live);
  }

  /** Where the user can still answer a request the hub cannot (AD-54), from the roster. */
  private answerAt(row: AttentionRow): NonNullable<AttentionSummary["answerAt"]> {
    const record = this.options.roster.entry(row.sessionId)?.record;
    if (!record) return "terminal";
    if (record.holder === "host") return "host";
    if (record.holder === "plugin" || record.origin === "plugin") return "phpstorm";
    if (record.origin === "background") return "background";
    return "terminal";
  }

  // --- lifecycle -----------------------------------------------------------------------

  private open(sessionId: string, frame: PermissionRequestFrame): void {
    const { log, roster } = this.options;
    const existing = this.byHostRequest(sessionId, frame.requestId);
    if (existing) {
      // A replay of a request reloaded at boot: the host's frame is the source of its input.
      existing.input = frame.input;
      existing.offered = sessionSuggestions(frame.suggestions);
      existing.inputKnown = true;
      return;
    }
    const entry = roster.entry(sessionId);
    if (!entry) {
      log.warn("attention_skipped", { sessionId, requestId: frame.requestId, reason: "unknown" });
      return;
    }
    const offered = sessionSuggestions(frame.suggestions);
    const text = inputText(frame.toolName, frame.input);
    const isQuestion = frame.toolName === "AskUserQuestion";
    const detail: AttentionDetail = {
      title: null,
      description: frame.decisionReason,
      inputText: text.text,
      cut: text.cut,
      questions: isQuestion ? parseQuestions(frame.input) : [],
      suggestions: offered.map(({ suggestionId, label, scope, subject }) => ({
        suggestionId,
        label,
        scope,
        subject,
      })),
    };
    const at = this.now();
    const row: AttentionRow = {
      id: this.newId(),
      sessionId,
      projectId: entry.record.projectId,
      agentId: frame.agentId,
      kind: isQuestion ? "question" : "permission",
      toolName: frame.toolName,
      toolUseId: frame.toolUseId,
      promptId: null,
      inputSha256: null,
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
    this.commitOpen(row, detail, frame.input, offered, frame.suggestions, {
      source: "host",
      holdId: null,
      openedMono: this.lastMono,
      closedMono: null,
    });
  }

  /** Stores a new open request, keeps it in memory, and announces it. */
  private commitOpen(
    row: AttentionRow,
    detail: AttentionDetail,
    input: Record<string, unknown>,
    offered: OfferedSuggestion[],
    rawSuggestions: readonly unknown[] | null,
    extra: Pick<Live, "source" | "holdId" | "openedMono" | "closedMono">,
  ): void {
    const { db, log } = this.options;
    const { sessionId } = row;
    const stored = { input, suggestions: rawSuggestions === null ? null : [...rawSuggestions] };
    try {
      inTransaction(db, () => {
        // A row of the same tool call already resolved (a reconcile, a session end or an
        // earlier answer, then the host's `ready.pending`) opens again under its own id.
        const earlier = getAttentionByToolUse(db, sessionId, row.toolUseId);
        if (earlier) {
          row.id = earlier.id;
          reopenAttention(db, row, detail, stored);
        } else {
          insertAttention(db, row, detail, stored);
        }
      });
    } catch (error) {
      // Memory (and so the snapshot) still holds it: the user can answer it.
      log.error("attention_store_failed", {
        id: row.id,
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
    this.live.set(row.id, {
      row,
      detail,
      input,
      offered,
      claim: null,
      reloaded: false,
      routeFailed: false,
      inputKnown: true,
      ...extra,
    });
    log.info("attention_opened", {
      id: row.id,
      sessionId,
      kind: row.kind,
      toolName: row.toolName,
      channel: row.channel,
      source: extra.source,
      matched: row.toolUseId !== null,
      suggestions: offered.length,
      // Shapes only (type, destination, field names): no rule content, no paths (drift record).
      suggestionShapes: suggestionShapes(rawSuggestions).join(" "),
    });
    this.options.bus.publish(EventTypes.attentionOpened, { attention: this.summary(row) });
    this.countChanged(sessionId, row.openedAt);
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
    this.resolvedMono.set(row.sessionId, this.monoNow());
    // Every non-hub resolution frees the shim (204); after a hub answer the hold is gone.
    if (live.holdId !== null) this.options.held?.release(live.holdId);
    live.holdId = null;
    try {
      inTransaction(db, () => resolveAttention(db, row.id, resolution));
    } catch (error) {
      log.error("attention_store_failed", {
        id: row.id,
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
    if (resolution.state === "answered_in_hub" || resolution.state === "answered_elsewhere") {
      this.options.answers?.attention({
        kind: row.kind,
        origin: resolution.state === "answered_in_hub" ? "hub" : "elsewhere",
        channel: row.channel !== "none" ? row.channel : live.source,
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
      answerAt: row.state === "open" && row.channel === "none" ? this.answerAt(row) : null,
      openedAt: toTime(row.openedAt),
      resolvedAt: row.resolvedAt === null ? null : toTime(row.resolvedAt),
      resolvedBy: row.resolvedBy,
      decision: row.decision,
      deviceName: row.deviceId === null ? null : this.options.deviceName(row.deviceId),
    };
  }
}
