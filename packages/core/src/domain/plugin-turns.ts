/**
 * FB-49 P12: the turn and hub-message ledger for provider plugins that keep none of their own.
 * Two halves:
 *
 * - the events `turn.started` and `turn.ended` of a plugin: a started turn with the SHA-256 of its
 *   prompt is matched against the hub's own messages of the session (counted as `hub` once, any
 *   other hash is `elsewhere`; no hash is not counted); an ended turn stores `lastTurnEndAt` (the
 *   unseen mark), writes one `turn.end` row with its origin and sets the ask rule's `turnEnded`;
 * - the `MessageLedger` the steer commands use around a plugin's `session.message`,
 *   `session.continue` and `session.launch` ops: the hash is registered before the op (the plugin's
 *   turn can start before the op's result), kept only when the op took, and dropped when it failed.
 *
 * A launch has no session id yet: its hash waits per provider, and the first `turn.started` of a
 * session first seen after the launch began with the same hash binds it.
 *
 * Content rule: only SHA-256 hashes of texts are kept, never the texts. Logs carry the provider,
 * the event and a code.
 */
import { createHash } from "node:crypto";
import type { Clock } from "./clock.ts";
import {
  type AnswerChannel,
  type AnswerLedger,
  type HubMessageKind,
  MATCH_WINDOW_MS,
  type PendingAnswer,
} from "./metrics/answers.ts";
import type { Roster } from "./roster.ts";

/** A `turn.ended` older than this is dropped. */
export const TURN_MAX_AGE_MS = 24 * 3_600_000;
/** Pending launches older than this are forgotten (the op's own timeout is shorter). */
const LAUNCH_MAX_AGE_MS = 120_000;
/** Sessions the turn memory keeps (the oldest go first). */
const MEMORY_MAX = 5_000;

/** The part of the answer ledger the plugin turns use. */
export type TurnAnswers = Pick<
  AnswerLedger,
  "begin" | "commit" | "abort" | "prompt" | "turnOrigin" | "turnEnd" | "interrupt" | "now"
>;

interface Launch {
  sha: string;
  startedAt: number;
  sessionId: string | null;
  entry: PendingAnswer | null;
}

/** One hub send in flight; opaque to the steer commands. */
export interface MessageTicket {
  readonly kind: HubMessageKind;
  /** Replaced when the plugin says what the agent really gets (`message.composed`). */
  sha: string;
  sessionId: string | null;
  entry: PendingAnswer | null;
  launch: Launch | null;
  readonly hubMessageId: string | null;
  /** The mark of this send in the turn memory; null for a launch. */
  readonly sent: { at: number } | null;
}

/** What the steer commands call around a plugin's message, continue and launch ops. */
export interface MessageLedger {
  /**
   * Before the op; `sessionId` is null for a launch whose id the plugin chooses. `text` is what
   * the op carries; `hubMessageId` lets the plugin say it became another (`composed`).
   */
  begin(
    kind: HubMessageKind,
    text: string,
    sessionId: string | null,
    hubMessageId?: string,
  ): MessageTicket;
  /** The op took: `sessionId` is the core's id of the session a launch started. */
  commit(
    ticket: MessageTicket,
    details: {
      sessionId?: string;
      channel: AnswerChannel;
      deviceId?: string | null;
      /** The agent's own id of the message (the conversation's "from the hub" mark). */
      agentMessageId?: string | undefined;
    },
  ): void;
  /** The op failed: nothing is counted. */
  abort(ticket: MessageTicket): void;
  /** An accepted interrupt. */
  interrupt(sessionId: string, channel: AnswerChannel, deviceId?: string | null): void;
}

export interface PluginTurnsOptions {
  answers: TurnAnswers;
  roster: Pick<Roster, "entry">;
  clock?: Pick<Clock, "wall">;
  /** Stores `lastTurnEndAt` (the unseen mark) of a plugin's session and publishes it. */
  setTurnEnd: (provider: string, sessionId: string, at: number) => void;
  /** One log line per provider, event and code (the caller dedupes). */
  drop: (provider: string, ev: string, code: string) => void;
}

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MEMORY_MAX) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
}

export class PluginTurns {
  private readonly options: PluginTurnsOptions;
  private readonly launches = new Map<string, Launch[]>();
  /** Per session: the `at` and hash of its last counted `turn.started`. */
  private readonly lastStart = new Map<string, { at: number; sha: string | undefined }>();
  /** Per session: the last turn ended and none started since (the ask rule). */
  private readonly turnEnded = new Map<string, true>();
  /** Per session: the `at` of its last counted `turn.ended` (survives `sessionGone`). */
  private readonly lastEnd = new Map<string, number>();
  /** Sends in flight by their hub message id (`message.composed`). */
  private readonly inFlight = new Map<string, { provider: string; ticket: MessageTicket }>();
  /** Per session: the last hub send no turn started for yet (a start without a hash may be its). */
  private readonly hubSent = new Map<string, { at: number }>();
  /** Wall time this core started: an end before it, with no memory, is a replay. */
  private readonly bootAt: number;

  constructor(options: PluginTurnsOptions) {
    this.options = options;
    this.bootAt = this.now();
  }

  private now(): number {
    return this.options.clock?.wall() ?? this.options.answers.now();
  }

  // --- the ask rule's facts --------------------------------------------------------------

  /** `ParentFacts` of a session: a plugin reports no open subagent call of the main agent. */
  parent(sessionId: string): { turnEnded: boolean; openAgentCall: boolean } {
    return { turnEnded: this.turnEnded.has(sessionId), openAgentCall: false };
  }

  /**
   * The session is not live any more: the ask rule's flag goes. The last counted start and end
   * stay, so a resync after a crash does not count the same turn again.
   */
  sessionGone(sessionId: string): void {
    this.turnEnded.delete(sessionId);
  }

  // --- events ----------------------------------------------------------------------------

  /** `turn.started`; `sessionId` is the core's id. */
  started(provider: string, sessionId: string, atIso: string, promptHash?: string): void {
    const entry = this.options.roster.entry(sessionId);
    if (entry === undefined || entry.record.provider !== provider) {
      this.options.drop(provider, "turn.started", "session_unknown");
      return;
    }
    const now = this.now();
    const parsed = Date.parse(atIso);
    if (Number.isNaN(parsed)) return;
    const at = Math.min(parsed, now);
    if (now - at > TURN_MAX_AGE_MS) {
      this.options.drop(provider, "turn.started", "too_old");
      return;
    }
    const last = this.lastStart.get(sessionId);
    // A replay; two prompts taken in the same millisecond differ by their hash.
    if (last !== undefined && (at < last.at || (at === last.at && promptHash === last.sha))) return;
    remember(this.lastStart, sessionId, { at, sha: promptHash });
    this.turnEnded.delete(sessionId);
    const { answers } = this.options;
    const sent = this.hubSent.get(sessionId);
    this.hubSent.delete(sessionId);
    if (promptHash === undefined) {
      // No text to match: the turn is the hub's when a hub message or launch went just before it.
      const fromHub =
        (sent !== undefined && now - sent.at <= MATCH_WINDOW_MS) ||
        this.launchFor(provider, entry.record.firstSeenAt) !== null;
      answers.turnOrigin(sessionId, fromHub ? "hub" : "elsewhere");
      return;
    }
    const launch = this.launchFor(provider, entry.record.firstSeenAt, promptHash);
    if (launch !== null) {
      launch.sessionId = sessionId;
      launch.entry = answers.begin(sessionId, promptHash, launch.startedAt);
    }
    answers.prompt(sessionId, entry.record.projectId, promptHash, at, entry.record.holder);
  }

  /** `message.composed`: the hash of the text a send in flight reaches the agent with. */
  composed(provider: string, sessionId: string, hubMessageId: string, sha: string): void {
    const held = this.inFlight.get(hubMessageId);
    if (held === undefined || held.provider !== provider || held.ticket.sessionId !== sessionId) {
      this.options.drop(provider, "message.composed", "message_unknown");
      return;
    }
    const { ticket } = held;
    ticket.sha = sha;
    if (ticket.entry !== null) ticket.entry.sha = sha;
  }

  /**
   * `turn.ended`; `sessionId` is the core's id. `mark: false`: the session's own
   * `lastTurnEndAt` says what is unseen.
   */
  ended(provider: string, sessionId: string, atIso: string, mark = true): void {
    const entry = this.options.roster.entry(sessionId);
    if (entry === undefined || entry.record.provider !== provider) {
      this.options.drop(provider, "turn.ended", "session_unknown");
      return;
    }
    const now = this.now();
    const parsed = Date.parse(atIso);
    if (Number.isNaN(parsed)) return;
    const at = Math.min(parsed, now);
    if (now - at > TURN_MAX_AGE_MS) {
      this.options.drop(provider, "turn.ended", "too_old");
      return;
    }
    const known = this.lastEnd.get(sessionId);
    // No memory of the session and an end from before this core started: a replay after a
    // restart. It moves the mark below but is not counted.
    const counted = known === undefined ? at >= this.bootAt : at > known;
    const marked = entry.record.lastTurnEndAt;
    if (mark && (marked === null || at > marked)) {
      this.options.setTurnEnd(provider, sessionId, at);
    }
    if (known !== undefined && at <= known) return;
    remember(this.lastEnd, sessionId, Math.max(at, known ?? at));
    if (counted) this.options.answers.turnEnd(sessionId, entry.record.projectId, at);
    remember(this.turnEnded, sessionId, true);
  }

  /** The unbound launch begun before the session was first seen, with this hash when one is given. */
  private launchFor(provider: string, firstSeenAt: number, sha?: string): Launch | null {
    const list = this.launches.get(provider);
    if (list === undefined) return null;
    return (
      list.find(
        (launch) =>
          launch.entry === null &&
          (sha === undefined || launch.sha === sha) &&
          firstSeenAt >= launch.startedAt,
      ) ?? null
    );
  }

  // --- the ledger of the steer commands ---------------------------------------------------

  ledgerFor(provider: string): MessageLedger {
    const { answers, roster } = this.options;
    const dropLaunch = (ticket: MessageTicket): void => {
      const { launch } = ticket;
      if (launch === null) return;
      const list = this.launches.get(provider);
      if (list === undefined) return;
      const rest = list.filter((item) => item !== launch);
      if (rest.length === 0) this.launches.delete(provider);
      else this.launches.set(provider, rest);
    };
    const settled = (ticket: MessageTicket): void => {
      if (ticket.hubMessageId !== null) this.inFlight.delete(ticket.hubMessageId);
    };
    return {
      begin: (kind, text, sessionId, hubMessageId) => {
        const sha = sha256(text);
        const id = hubMessageId ?? null;
        if (sessionId !== null) {
          const sent = { at: answers.now() };
          remember(this.hubSent, sessionId, sent);
          const entry = answers.begin(sessionId, sha);
          const ticket = { kind, sha, sessionId, entry, launch: null, hubMessageId: id, sent };
          if (id !== null) this.inFlight.set(id, { provider, ticket });
          return ticket;
        }
        const startedAt = answers.now();
        const kept = (this.launches.get(provider) ?? []).filter(
          (item) => startedAt - item.startedAt <= LAUNCH_MAX_AGE_MS,
        );
        const launch: Launch = { sha, startedAt, sessionId: null, entry: null };
        this.launches.set(provider, [...kept, launch]);
        return { kind, sha, sessionId: null, entry: null, launch, hubMessageId: id, sent: null };
      },
      commit: (ticket, details) => {
        settled(ticket);
        dropLaunch(ticket);
        let { entry } = ticket;
        const sessionId = ticket.launch?.sessionId ?? ticket.sessionId ?? details.sessionId;
        if (sessionId === undefined || sessionId === null) return;
        // A launched session whose first turn did not start yet.
        if (ticket.launch !== null && !this.lastStart.has(sessionId)) {
          remember(this.hubSent, sessionId, { at: answers.now() });
        }
        // The launch's turn did not start yet: the hash is registered now, the turn matches it.
        entry ??= ticket.launch?.entry ?? answers.begin(sessionId, ticket.sha);
        answers.commit(entry, {
          kind: ticket.kind,
          channel: details.channel,
          sdkUuid: details.agentMessageId ?? null,
          projectId: roster.entry(sessionId)?.record.projectId ?? null,
          at: answers.now(),
          deviceId: details.deviceId,
        });
      },
      abort: (ticket) => {
        settled(ticket);
        dropLaunch(ticket);
        // Only its own mark: an earlier message of the session may still wait for its turn.
        const own = ticket.sessionId;
        if (own !== null && this.hubSent.get(own) === ticket.sent) this.hubSent.delete(own);
        const entry = ticket.entry ?? ticket.launch?.entry ?? null;
        if (entry !== null) answers.abort(entry);
      },
      interrupt: (sessionId, channel, deviceId) => {
        answers.interrupt({
          sessionId,
          projectId: roster.entry(sessionId)?.record.projectId ?? null,
          channel,
          at: answers.now(),
          deviceId,
        });
      },
    };
  }
}
