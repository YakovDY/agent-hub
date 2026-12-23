/**
 * The Claude attention producer (AD-50, AD-51, AD-107). The generic request store — ids, the
 * `open → answering → resolved` compare-and-set, events, metrics, list/get, boot reload —
 * lives in `domain/attention/requests.ts` (`AttentionRequests`); this class holds only Claude's
 * state and rules and drives that store through an `AttentionProducer`:
 *
 * - the producers: host frames (`permission.request`, `permission.closed`, `ready.pending`,
 *   HL4), a held `PermissionRequest` matched to its `PreToolUse` by input hash (AD-50) and
 *   poll-only requests;
 * - the answered-elsewhere signals (AD-53), the channel of a released request (AD-56) and
 *   `answerAt`;
 * - the delivery of a decision through the `Responder` (AD-54).
 *
 * The public methods keep their E03 shapes: the generic ones delegate to the store.
 *
 * Content rule (AD-18, AD-51): the tool input and the raw suggestions live in memory only while
 * the request is open; logs carry ids, states, codes and durations.
 */
import type {
  Attention,
  AttentionChannel,
  AttentionDetail,
  AttentionSummary,
  ReconcilePoll,
  Session,
} from "@agent-hub/contract";
import { ErrorCodes } from "@agent-hub/contract";
import { CLAUDE_PROVIDER } from "@agent-hub/contract/provider";
import {
  type OpArgs,
  type OpName,
  OpSchemas,
  type OpValue,
  ProviderError,
} from "@agent-hub/contract/provider/v2";
import {
  type DeliveryGateway,
  gatewayDelivery,
} from "@agent-hub/core/internal/domain/attention/gateway-delivery";
import {
  type AnswerAt,
  type AnswerInput,
  type AnswerOutcome,
  type AttentionProducer,
  AttentionRequests,
  type DeliveryOutcome,
  failure,
  type Held,
  RECENT_MS,
} from "@agent-hub/core/internal/domain/attention/requests";
import type { AnswerLedger } from "@agent-hub/core/internal/domain/metrics/answers";
import type { EventBus } from "@agent-hub/core/internal/events/bus";
import { mapProviderError } from "@agent-hub/core/internal/providers/gateway";
import { ProviderCallError } from "@agent-hub/core/internal/providers/runtime/runtime";
import { type AttentionRow, getAttentionByToolUse } from "@agent-hub/core/internal/store/attention";
import type { Db } from "@agent-hub/core/internal/store/db";
import type { Logger } from "@agent-hub/platform/log";
import type {
  PermissionClosedFrame,
  PermissionRequestFrame,
} from "@agent-hub/session-host/protocol";
import { ulid } from "ulid";
import type { Responder } from "../control/approval-responder.ts";
import type { PluginRoute } from "../control/message-router.ts";
import { refusal } from "../control-ops.ts";
import type { HeldHooks } from "../hook-ingress/held.ts";
import type { PermissionContent } from "../hook-ingress/ingress.ts";
import { type ClaudeEntry, mapStatus } from "../sessions.ts";
import type { HookSignal, HostSignal, PollSignal, Signal } from "../signals.ts";
import { inputText } from "./input-text.ts";
import { type CallKey, type Candidate, Candidates, sameCall } from "./matching.ts";
import { answeredInput, parseQuestions } from "./questions.ts";
import { answerToolVersionOk } from "./route-pin.ts";
import { type OfferedSuggestion, sessionSuggestions } from "./suggestions.ts";

export type { AnswerInput, AnswerOutcome };
export { RECENT_MS };

/** Claude's state of an open request (the only place its input and raw suggestions live). */
interface Live {
  /** The key the request is known by in the store (its first id). */
  readonly key: string;
  /** The store's row (current; gone once the request left memory). */
  readonly row: AttentionRow;
  /** The last row the store held (kept once the request left memory). */
  lastRow: AttentionRow | null;
  input: Record<string, unknown>;
  offered: OfferedSuggestion[];
  /** Who raised it: the session host, a held hook, or a poll that saw a wait (AD-50). */
  source: "host" | "hook" | "poll";
  /** The held connection (`HeldHooks` id) while it is open; null once closed or released. */
  holdId: string | null;
  /** Monotonic time (signal clock) the request opened; the poll rule of AD-53 counts from it. */
  openedMono: number;
  /** Monotonic time the held connection closed while the request was open (AD-53 rule 4). */
  closedMono: number | null;
  /** A route answer failed (not busy, not gone): the request stays `none` for good (AD-56). */
  routeFailed: boolean;
  /** The raw input is known (false for a row written before migration 0011). */
  inputKnown: boolean;
}

type LiveState = Omit<Live, "key" | "row" | "lastRow">;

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

export interface AttentionDomainOptions {
  db: Db;
  bus: EventBus;
  log: Logger;
  /** `entry` comes from Claude's sessions (it reads `lastStateHookMono`), the wire form from the store. */
  roster: {
    entry(sessionId: string): ClaudeEntry | undefined;
    wireIfInRoster(sessionId: string, now: number): Session | null;
  };
  responder: Responder;
  /** At least one paired interface is connected now (AD-59 `desk`); only used when `requests` is absent. */
  desk?: () => boolean;
  /** The name of a paired device, or null once it was revoked; only used when `requests` is absent. */
  deviceName?: (deviceId: string) => string | null;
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
  /** Only used when `requests` is absent. */
  answers?: Pick<AnswerLedger, "attention"> & Partial<Pick<AnswerLedger, "attentionWait">>;
  /** `pluginAnswerFallback`: released PhpStorm prompts may use route `answer_tool` (AD-56). */
  pluginAnswerFallback?: boolean;
  /**
   * The generic request store this producer attaches to (one producer per store). Absent: the
   * domain builds its own from the options above (tests).
   */
  requests?: AttentionRequests;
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
  private readonly requests: AttentionRequests;
  /** Claude's state of the open requests, by store key. */
  private readonly states = new Map<string, Live>();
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
    this.requests =
      options.requests ??
      new AttentionRequests({
        db: options.db,
        bus: options.bus,
        log: options.log,
        roster: options.roster,
        // The same path the core takes: the op, its value check and the gateway's error map.
        deliver: gatewayDelivery(() => this.inProcessGateway()),
        desk: options.desk ?? (() => false),
        deviceName: options.deviceName ?? (() => null),
        ...(options.now ? { now: options.now } : {}),
        ...(options.newId ? { newId: options.newId } : {}),
        ...(options.answers ? { answers: options.answers } : {}),
      });
    this.requests.attach(this.producer());
  }

  /** The store's view of this domain: checks, delivery and the Claude rules. */
  private producer(): AttentionProducer {
    return {
      provider: CLAUDE_PROVIDER,
      deliveryFailed: (key, failed) => {
        const live = this.states.get(key);
        // The route failed for any reason but "busy": the request now shows where to answer, and
        // stays there (AD-56, `x-plugin-route-use`).
        if (live && failed.channel === "route" && failed.why !== "busy") {
          live.routeFailed = true;
          this.requests.setChannel(key, "none");
        }
      },
      answerAt: (row) => this.answerAt(row),
      released: (key, why, row) => this.released(key, why, row),
      projectForgotten: (projectId) => {
        for (const [id, pending] of [...this.pending]) {
          if (pending.projectId === projectId) this.dropPending(id);
        }
      },
      settle: (key, poll) => this.settle(key, poll),
      reconciled: (key) => {
        const live = this.states.get(key);
        if (live) this.classify(live);
      },
    };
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

  /** Claude's state for `key`, with the store's row as a live view. */
  private track(key: string, state: LiveState): Live {
    const requests = this.requests;
    const live: Live = {
      key,
      ...state,
      lastRow: null,
      get row(): AttentionRow {
        const row = requests.row(key) ?? live.lastRow;
        if (!row) throw new Error("attention request has no row");
        return row;
      },
    };
    this.states.set(key, live);
    return live;
  }

  /** The open requests with Claude state, oldest first. */
  private lives(): Live[] {
    const out: Live[] = [];
    for (const key of this.requests.keys()) {
      const live = this.states.get(key);
      if (live) out.push(live);
    }
    return out;
  }

  private ofSession(sessionId: string): Live[] {
    return this.lives().filter((live) => live.row.sessionId === sessionId);
  }

  private byHostRequest(sessionId: string, requestId: string): Live | undefined {
    return this.lives().find(
      (live) => live.row.sessionId === sessionId && live.row.hostRequestId === requestId,
    );
  }

  /**
   * Boot (before any host link and the reconcile's first poll, story 3.4, AD-56): rows a
   * previous core run left open come back into memory with their stored input, nothing is
   * emitted and nothing is sent. The reconcile's `attention` step then settles them.
   */
  boot(): number {
    const bootMono = this.monoNow();
    return this.requests.boot(({ row, stored }) => {
      const source: Live["source"] =
        row.hostRequestId !== null
          ? "host"
          : row.inputSha256 !== null || row.promptId !== null
            ? "hook"
            : "poll";
      this.track(row.id, {
        input: stored?.input ?? {},
        offered: sessionSuggestions(stored?.suggestions ?? null),
        source,
        holdId: null,
        openedMono: Number.NEGATIVE_INFINITY,
        closedMono: bootMono,
        routeFailed: false,
        inputKnown: stored !== null,
      });
      return source;
    });
  }

  /**
   * The reconcile's `attention` step (story 3.4; runs after the hosts replayed `ready.pending`):
   * settles the rows loaded at boot, then re-classifies every non-host request's channel (AD-56).
   * A reloaded row whose session is not live is `gone`; with a good poll, one whose session no
   * longer waits for it was `answered_elsewhere`; both by `reconcile`. It sends nothing (INV-6).
   */
  reconcile(trigger: string, poll: ReconcilePoll): void {
    this.requests.reconcile(trigger, poll);
  }

  /** The settle verdict of a request reloaded at boot (the store clears its flag first). */
  private settle(key: string, poll: ReconcilePoll): Held | null {
    const live = this.states.get(key);
    if (!live) return null;
    const record = this.options.roster.entry(live.row.sessionId)?.record;
    if (!record?.live || record.state === "asleep" || record.state === "ended") {
      this.options.log.info("attention_session_gone", {
        id: live.row.id,
        known: record !== undefined,
        live: record?.live ?? null,
        state: record?.state ?? null,
      });
      return { state: "gone", resolvedBy: "reconcile" };
    }
    if (
      live.source !== "host" &&
      poll === "ok" &&
      (record.state !== "waiting" || !this.explains(live, record.waitingFor))
    ) {
      return { state: "answered_elsewhere", resolvedBy: "reconcile" };
    }
    return null;
  }

  /** Open requests of a session (`Session.attentionCount`); a claimed one still counts. */
  count(sessionId: string): number {
    return this.requests.count(sessionId);
  }

  /**
   * Row P5′ (AD-55): the session has an open question of the host or a held hook (a pending
   * one still matching its `PreToolUse` counts). A poll-only question does not: it has no
   * questions and keeps the poll's `input needed`.
   */
  hasOpenQuestion(sessionId: string): boolean {
    for (const live of this.lives()) {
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
    return this.requests.openSummaries();
  }

  /** `GET /api/v1/attention`: open (oldest first) or resolved in the last 24 h (newest first). */
  list(state: "open" | "recent", limit: number): AttentionSummary[] {
    return this.requests.list(state, limit);
  }

  /** `GET /api/v1/attention/{id}`: the detail while open, else null; null for an unknown id. */
  get(id: string): Attention | null {
    return this.requests.get(id);
  }

  /** The API's read: a Claude request always holds its detail, so nothing is asked (FB-83). */
  read(id: string): Promise<Attention | "unavailable" | null> {
    return this.requests.read(id);
  }

  /**
   * A removed project's rows went with it (cascade): its open requests leave memory without
   * events (clients drop them on `project.removed`). An answer in flight still finishes.
   */
  forgetProject(projectId: string): void {
    this.requests.forgetProject(projectId);
  }

  /** `attention.answer` (AD-50 compare-and-set, AD-54 routing). */
  answer(input: AnswerInput): Promise<AnswerOutcome> {
    return this.requests.answer(input);
  }

  /** A request left the store's memory: the hold is released and Claude's state dropped. */
  private released(key: string, why: "resolved" | "forgotten", row: AttentionRow): void {
    if (why === "resolved") this.resolvedMono.set(row.sessionId, this.monoNow());
    const live = this.states.get(key);
    if (!live) return;
    live.lastRow = row;
    // Every non-hub resolution frees the shim (204); after a hub answer the hold is gone.
    if (live.holdId !== null) this.options.held?.release(live.holdId);
    live.holdId = null;
    this.states.delete(key);
  }

  // --- answers: Claude's checks and delivery -----------------------------------------------

  /**
   * Op `attention.answer` (FB-49 P6b): the plugin's checks, then the delivery, in one call the
   * core makes while it holds the request's `answering` claim. A refused answer is a `refused`
   * result; the three delivery outcomes are the value.
   */
  async answerOp(args: OpArgs<"attention.answer">): Promise<OpValue<"attention.answer">> {
    const outcome = await this.answerDirect(args.key, {
      attentionId: "",
      behavior: args.behavior,
      ...(args.message !== undefined ? { message: args.message } : {}),
      ...(args.answers !== undefined ? { answers: args.answers } : {}),
      ...(args.suggestionId !== undefined ? { suggestionId: args.suggestionId } : {}),
      deviceId: null,
    });
    switch (outcome.kind) {
      case "refused": {
        const { status, code, message, details } = outcome.outcome;
        throw refusal({ status, code, message, ...(details ? { details } : {}) });
      }
      case "gone": {
        const known = ["elsewhere", "session_end", "interrupt", "reconcile"] as const;
        const resolvedBy = known.find((item) => item === outcome.resolvedBy) ?? "session_end";
        return { gone: { code: outcome.code.slice(0, 64), resolvedBy } };
      }
      case "failed":
        return { failed: { why: outcome.why.slice(0, 64) } };
      default:
        return {};
    }
  }

  /** The standalone store's gateway: `attention.answer` runs here, errors mapped as the core's gateway does. */
  private inProcessGateway(): DeliveryGateway {
    return {
      call: async <O extends OpName>(_target: { provider: string }, op: O, args: OpArgs<O>) => {
        try {
          const value = await this.answerOp(args as OpArgs<"attention.answer">);
          return OpSchemas[op].value.parse(value) as OpValue<O>;
        } catch (error) {
          throw mapProviderError(
            CLAUDE_PROVIDER,
            error instanceof ProviderError
              ? new ProviderCallError(error.code, error.message, { details: error.details })
              : new ProviderCallError("internal"),
          );
        }
      },
    };
  }

  /** The vet, then the delivery, as the store's outcome. */
  private async answerDirect(key: string, input: AnswerInput): Promise<DeliveryOutcome> {
    const vetoed = this.vet(key, input);
    if (vetoed !== null && !vetoed.ok) return { kind: "refused", outcome: vetoed };
    return this.deliver(key, input);
  }

  private vet(key: string, input: AnswerInput): AnswerOutcome | null {
    const live = this.states.get(key);
    if (!live) return null;
    if (input.suggestionId !== undefined) {
      if (live.row.channel === "route") {
        return failure(400, ErrorCodes.badRequest, "A plugin-route answer takes no suggestion.");
      }
      if (!live.offered.some((o) => o.suggestionId === input.suggestionId)) {
        return failure(400, ErrorCodes.badRequest, "This request offers no such suggestion.");
      }
    }
    if (live.row.channel === "route" && !this.routeEligible(live.row, live)) {
      // The pins no longer hold: show where to answer instead of calling the route.
      // The answer holds the store's claim, which `classify` otherwise respects.
      this.classify(live, true);
      return failure(422, ErrorCodes.notAnswerable, "The hub cannot answer this request.", {
        answerAt: this.answerAt(live.row),
      });
    }
    return null;
  }

  private async deliver(key: string, input: AnswerInput): Promise<DeliveryOutcome> {
    const live = this.states.get(key);
    if (!live) return { kind: "failed", why: "gone" };
    const { row } = live;
    const suggestion =
      input.suggestionId === undefined
        ? null
        : (live.offered.find((o) => o.suggestionId === input.suggestionId) ?? null);
    const typed = input.message?.trim() ?? "";
    const outcome = await this.options.responder.answer(
      {
        sessionId: row.sessionId,
        channel: row.channel,
        hostRequestId: row.hostRequestId,
        holdId: live.holdId,
        toolUseId: row.toolUseId,
        pid: this.options.roster.entry(row.sessionId)?.record.pid ?? null,
        ...(input.behavior === "allow" && row.kind === "question" && input.answers
          ? { input: answeredInput(live.input, input.answers), edited: true }
          : { input: live.input }),
      },
      {
        behavior: input.behavior,
        message: input.behavior === "deny" && typed.length > 0 ? (input.message ?? null) : null,
        suggestion: suggestion?.suggestion ?? null,
      },
    );
    if (outcome.kind !== "gone") return outcome;
    // A route 404 means the plugin no longer holds the call (answered or cancelled there): the
    // session usually lives, so it is not a session end.
    return {
      kind: "gone",
      code: outcome.code,
      resolvedBy: outcome.code === "not_holding" ? "elsewhere" : "session_end",
    };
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
      if (this.requests.claimed(live.key)) return;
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
    for (const live of this.lives()) {
      if (live.source !== "host" && live.holdId === null && !this.requests.isReloaded(live.key))
        this.classify(live);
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
    for (const live of this.lives()) {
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
    if (live.source === "host" || (this.requests.claimed(live.key) && !force)) return;
    const channel: AttentionChannel =
      live.holdId !== null ? "hook" : this.routeEligible(live.row, live) ? "route" : "none";
    if (channel !== live.row.channel) this.requests.setChannel(live.key, channel);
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
        matched = live.key;
        break;
      }
    }
    // AD-53 rule 2: another tool call of the same agent cannot start while it waits.
    for (const live of this.requestsOf(sessionId, key.agentId)) {
      if (live.key !== matched && live.row.toolUseId !== toolUseId) this.elsewhere(live);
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
    if (this.requests.keys().length === 0) return;
    for (const live of this.lives()) {
      if (live.source === "host" || this.requests.isReloaded(live.key)) continue;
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
    for (const live of this.lives()) {
      if (live.source === "host" || this.requests.isReloaded(live.key)) continue;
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
    for (const live of this.lives()) {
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
    const channel: AttentionChannel =
      pending.holdId !== null
        ? "hook"
        : this.routeEligible(
              { sessionId: pending.sessionId, toolUseId },
              { routeFailed: false, inputKnown: true },
            )
          ? "route"
          : "none";
    this.track(pending.id, {
      input: pending.input,
      offered,
      source: "hook",
      holdId: pending.holdId,
      openedMono: pending.openedMono,
      closedMono: pending.closedMono,
      routeFailed: false,
      inputKnown: true,
    });
    this.requests.open({
      key: pending.id,
      id: pending.id,
      sessionId: pending.sessionId,
      projectId: entry.record.projectId,
      agentId: key.agentId,
      kind: isQuestion ? "question" : "permission",
      toolName: key.toolName,
      toolUseId,
      channel,
      match: { promptId: key.promptId, inputSha256: key.sha, hostRequestId: null },
      detail,
      stored: {
        input: pending.input,
        suggestions: pending.suggestions === null ? null : [...pending.suggestions],
      },
      source: "hook",
      logFields: {
        source: "hook",
        matched: toolUseId !== null,
        suggestions: offered.length,
        // Shapes only (type, destination, field names): no rule content, no paths (drift record).
        suggestionShapes: suggestionShapes(pending.suggestions).join(" "),
      },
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
    const key = this.newId();
    this.track(key, {
      input: {},
      offered: [],
      source: "poll",
      holdId: null,
      openedMono: mono,
      closedMono: null,
      routeFailed: false,
      inputKnown: true,
    });
    this.requests.open({
      key,
      id: key,
      sessionId,
      projectId: entry.record.projectId,
      agentId: null,
      kind,
      toolName,
      toolUseId: null,
      channel: "none",
      match: { promptId: null, inputSha256: null, hostRequestId: null },
      detail,
      stored: { input: {}, suggestions: null },
      source: "poll",
      logFields: { source: "poll", matched: false, suggestions: 0, suggestionShapes: "" },
    });
  }

  /** A late `PreToolUse` gives an open unmatched request its `toolUseId` (AD-50). */
  private matchLate(live: Live, candidate: Candidate): void {
    // A refused update (the unique `(session, tool_use_id)`) leaves the request unmatched.
    if (!this.requests.update(live.key, { toolUseId: candidate.toolUseId })) return;
    candidate.matched = true;
    // The call's id may make a released request answerable through the route (AD-56).
    this.classify(live);
  }

  /** Where the user can still answer a request the hub cannot (AD-54), from the roster. */
  private answerAt(row: AttentionRow): AnswerAt {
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
    const key = this.newId();
    this.track(key, {
      input: frame.input,
      offered,
      source: "host",
      holdId: null,
      openedMono: this.lastMono,
      closedMono: null,
      routeFailed: false,
      inputKnown: true,
    });
    this.requests.open({
      key,
      id: key,
      sessionId,
      projectId: entry.record.projectId,
      agentId: frame.agentId,
      kind: isQuestion ? "question" : "permission",
      toolName: frame.toolName,
      toolUseId: frame.toolUseId,
      channel: "host",
      match: { promptId: null, inputSha256: null, hostRequestId: frame.requestId },
      detail,
      stored: {
        input: frame.input,
        suggestions: frame.suggestions === null ? null : [...frame.suggestions],
      },
      source: "host",
      logFields: {
        source: "host",
        matched: frame.toolUseId !== null,
        suggestions: offered.length,
        // Shapes only (type, destination, field names): no rule content, no paths (drift record).
        suggestionShapes: suggestionShapes(frame.suggestions).join(" "),
      },
    });
  }

  private end(sessionId: string): void {
    for (const live of this.ofSession(sessionId)) {
      this.resolveOrHold(live, { state: "gone", resolvedBy: "session_end" });
    }
  }

  /** Resolves now, or holds the resolution while an answer is in flight (first held wins). */
  private resolveOrHold(live: Live, held: Held): void {
    this.requests.resolve(live.key, held);
  }
}
