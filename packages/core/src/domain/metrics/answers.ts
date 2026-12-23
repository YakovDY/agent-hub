/**
 * Answer origin for OKR-1 (AD-46): the single owner of `hub_messages` and the `answer.*`
 * metric rows. Every hub-sent message, launch and continue writes one `hub_messages` row
 * (SHA-256 of the text only, never the text) and an `answer.<kind>` metric with `origin hub`;
 * every accepted interrupt writes the metric alone. A `UserPromptSubmit` whose prompt hash
 * equals an unmatched hub message of that session within 60 s is that message (counted once,
 * as hub); any other prompt of a session whose holder is not `host` counts as
 * `answer.message` with `origin elsewhere`.
 *
 * Pending hashes live in memory for at most 60 s (while the send is under way, until it settles)
 * and are registered before the channel call
 * (the hook can beat the command's return); a failed send drops its entry. Matching never
 * creates traffic.
 */
import { randomUUID } from "node:crypto";
import { type AnswersMetrics, type DeviceKind, deviceKindOf } from "@agent-hub/contract";
import type { Logger } from "../../log.ts";
import type { Db } from "../../store/db.ts";
import { getDevice } from "../../store/devices.ts";
import { dayIndexOf, weekDates } from "./days.ts";

export const ANSWER_PREFIX = "answer.";
/** FB-74: one row per `Stop`-closed assistant turn; `origin` is who sent the turn's prompt. */
export const TURN_EVENT = "turn.end";
/** A hook matches a hub message sent at most this long before it. */
export const MATCH_WINDOW_MS = 60_000;
/** The answer kinds the weekly read always lists, in order (E03 adds approval, question). */
export const ANSWER_KINDS = [
  "message",
  "interrupt",
  "launch",
  "continue",
  "approval",
  "question",
] as const;

/** `watchdog` (E04 AD-66) is the hub's own status ask: a `hub_messages` row, never an `answer.*` metric. */
export type HubMessageKind = "message" | "launch" | "continue" | "watchdog";
export type AnswerChannel = "host" | "plugin";

/** One hub send in flight or recently committed; opaque to callers. */
export interface PendingAnswer {
  readonly id: string;
  readonly sessionId: string;
  /** The plugin may replace it while the send is in flight (`message.composed`). */
  sha: string;
  readonly createdAt: number;
  matched: boolean;
  matchedAt: number | null;
  committed: boolean;
  aborted: boolean;
}

export interface CommitDetails {
  kind: HubMessageKind;
  channel: AnswerChannel;
  sdkUuid: string | null;
  projectId: string | null;
  at: number;
  /** The paired device that sent it (AD-79); null for the admin socket, CLI or no device. */
  deviceId?: string | null;
}

export type PromptVerdict = "hub" | "elsewhere" | "none";

export interface AnswerLedgerOptions {
  db: Db;
  log: Logger;
  now?: () => number;
}

const codeOf = (error: unknown): string =>
  String((error as { code?: unknown } | null)?.code ?? "unknown");

export class AnswerLedger {
  private readonly db: Db;
  private readonly log: Logger;
  private readonly clock: () => number;
  private readonly pending = new Map<string, PendingAnswer[]>();
  /** Who sent each session's latest prompt (the origin of the turn it opens). */
  private readonly lastOrigin = new Map<string, "hub" | "elsewhere">();

  constructor(options: AnswerLedgerOptions) {
    this.db = options.db;
    this.log = options.log;
    this.clock = options.now ?? Date.now;
  }

  /** The ledger's clock (epoch ms), also the time of the sends it records. */
  now(): number {
    return this.clock();
  }

  /** Registers a hash before a send; pair with `commit` (accepted) or `abort` (failed). */
  begin(sessionId: string, sha: string, at: number = this.clock()): PendingAnswer {
    this.prune(at);
    const entry: PendingAnswer = {
      id: `msg_${randomUUID().replaceAll("-", "")}`,
      sessionId,
      sha,
      createdAt: at,
      matched: false,
      matchedAt: null,
      committed: false,
      aborted: false,
    };
    const list = this.pending.get(sessionId);
    if (list) list.push(entry);
    else this.pending.set(sessionId, [entry]);
    return entry;
  }

  /** The send failed: no row, no metric, and the hash no longer matches anything. */
  abort(entry: PendingAnswer): void {
    entry.aborted = true;
    this.drop(entry);
  }

  /** The send was accepted: writes the `hub_messages` row and the `answer.<kind>` metric. */
  commit(entry: PendingAnswer, details: CommitDetails): void {
    if (entry.committed || entry.aborted) return;
    entry.committed = true;
    if (details.kind !== "watchdog") this.lastOrigin.set(entry.sessionId, "hub");
    this.guard("answers_commit_failed", () => {
      // Two single statements, no transaction of their own: a caller may hold one open.
      this.db
        .prepare(
          "INSERT INTO hub_messages (id, session_id, kind, channel, sdk_uuid, prompt_sha256, sent_at, matched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          entry.id,
          entry.sessionId,
          details.kind,
          details.channel,
          details.sdkUuid,
          entry.sha,
          details.at,
          entry.matchedAt,
        );
      // OKR-1 counts the user's answers only: the watchdog's ask is not one.
      if (details.kind === "watchdog") return;
      this.metric(
        details.kind,
        "hub",
        details.channel,
        entry.sessionId,
        details.projectId,
        details.at,
        details.deviceId,
      );
    });
    this.prune(details.at);
  }

  /** An accepted interrupt: the metric only (it carries no text). */
  interrupt(details: {
    sessionId: string;
    projectId: string | null;
    channel: AnswerChannel;
    at: number;
    deviceId?: string | null;
  }): void {
    this.guard("answers_interrupt_failed", () =>
      this.metric(
        "interrupt",
        "hub",
        details.channel,
        details.sessionId,
        details.projectId,
        details.at,
        details.deviceId,
      ),
    );
  }

  /**
   * One admitted `UserPromptSubmit`: matches the oldest unmatched hub message of the session
   * sent within 60 s (`hub`: nothing more is counted), else counts `answer.message` elsewhere
   * unless a host holds the session (it only takes hub input; `none`).
   */
  prompt(
    sessionId: string,
    projectId: string | null,
    sha: string,
    at: number,
    holder: string | null | undefined,
  ): PromptVerdict {
    this.prune(at);
    const hit = this.pending
      .get(sessionId)
      ?.find(
        (entry) =>
          !entry.matched &&
          entry.sha === sha &&
          (!entry.committed || at - entry.createdAt <= MATCH_WINDOW_MS),
      );
    if (hit) {
      hit.matched = true;
      hit.matchedAt = at;
      this.lastOrigin.set(sessionId, "hub");
      if (hit.committed) {
        this.guard("answers_match_failed", () => {
          this.db.prepare("UPDATE hub_messages SET matched_at = ? WHERE id = ?").run(at, hit.id);
        });
      }
      return "hub";
    }
    if (holder === "host") return "none";
    this.lastOrigin.set(sessionId, "elsewhere");
    this.guard("answers_elsewhere_failed", () =>
      this.metric("message", "elsewhere", null, sessionId, projectId, at),
    );
    return "elsewhere";
  }

  /** FB-49 P12: a turn started by a prompt of unknown text: only its origin is kept, no answer is counted. */
  turnOrigin(sessionId: string, origin: "hub" | "elsewhere"): void {
    this.lastOrigin.set(sessionId, origin);
  }

  /**
   * A main-agent `Stop` closed a turn (FB-74): one `turn.end` row, `origin` `hub` when the
   * session's latest prompt was a hub message, else `elsewhere`. A write error is logged only.
   */
  turnEnd(sessionId: string, projectId: string | null, at: number): void {
    this.guard("turns_end_failed", () => {
      this.db
        .prepare(
          "INSERT INTO metric_events (name, session_id, project_id, started_at, ended_at, origin, detail, censored) VALUES (?, ?, ?, ?, ?, ?, NULL, 0)",
        )
        .run(
          TURN_EVENT,
          sessionId,
          projectId,
          at,
          at,
          this.lastOrigin.get(sessionId) ?? "elsewhere",
        );
    });
  }

  /**
   * A request that left `open` answered (AD-59): `answer.approval` (permission) or
   * `answer.question`, origin `hub` or `elsewhere`, `detail` the channel it came through.
   * A write error is logged by code and never reaches the resolve.
   */
  attention(details: {
    kind: "permission" | "question";
    origin: "hub" | "elsewhere";
    channel: string;
    sessionId: string;
    projectId: string | null;
    at: number;
    deviceId?: string | null;
  }): void {
    this.guard("answers_attention_failed", () =>
      this.metric(
        details.kind === "permission" ? "approval" : "question",
        details.origin,
        details.channel,
        details.sessionId,
        details.projectId,
        details.at,
        details.deviceId,
      ),
    );
  }

  /**
   * The wait of an answered attention request (AD-79): `attention.wait` from open to resolve,
   * with the answering device's kind (null when answered elsewhere or no device).
   */
  attentionWait(details: {
    sessionId: string;
    projectId: string | null;
    openedAt: number;
    resolvedAt: number;
    origin: "hub" | "elsewhere";
    deviceId?: string | null;
    /** The wait has a gap nobody here observed (its machine was offline). */
    censored?: boolean;
  }): void {
    this.guard("answers_wait_failed", () => {
      this.db
        .prepare(
          "INSERT INTO metric_events (name, session_id, project_id, started_at, ended_at, origin, detail, censored, device_kind) VALUES ('attention.wait', ?, ?, ?, ?, ?, NULL, ?, ?)",
        )
        .run(
          details.sessionId,
          details.projectId,
          details.openedAt,
          details.resolvedAt,
          details.origin,
          details.censored === true ? 1 : 0,
          details.origin === "hub" ? this.kindOf(details.deviceId) : null,
        );
    });
  }

  /** The device's kind now (stored with the row, so it survives a revoke); null when unknown. */
  private kindOf(deviceId: string | null | undefined): DeviceKind | null {
    if (!deviceId) return null;
    const device = getDevice(this.db, deviceId);
    return device ? deviceKindOf(device.origin, device.formFactor) : null;
  }

  /** `sdk_uuid`s of the session's hub-sent messages (conversation origin). */
  hubUuids(sessionId: string): Set<string> {
    const rows = this.db
      .prepare("SELECT sdk_uuid FROM hub_messages WHERE session_id = ? AND sdk_uuid IS NOT NULL")
      .all(sessionId) as Array<{ sdk_uuid: string }>;
    return new Set(rows.map((row) => row.sdk_uuid));
  }

  /**
   * SHA-256 hex of the session's hub-sent texts (conversation origin fallback), those of sends
   * still under way included: a transcript can hold a message before its send is recorded.
   */
  hubHashes(sessionId: string): Set<string> {
    const rows = this.db
      .prepare("SELECT prompt_sha256 FROM hub_messages WHERE session_id = ?")
      .all(sessionId) as Array<{ prompt_sha256: string }>;
    return new Set([
      ...rows.map((row) => row.prompt_sha256),
      ...(this.pending.get(sessionId) ?? []).map((entry) => entry.sha),
    ]);
  }

  private metric(
    kind: string,
    origin: "hub" | "elsewhere",
    detail: string | null,
    sessionId: string,
    projectId: string | null,
    at: number,
    deviceId?: string | null,
  ): void {
    // Only hub answers have a device; an elsewhere answer never does.
    const deviceKind = origin === "hub" ? this.kindOf(deviceId) : null;
    this.db
      .prepare(
        "INSERT INTO metric_events (name, session_id, project_id, started_at, ended_at, origin, detail, censored, device_kind) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)",
      )
      .run(`${ANSWER_PREFIX}${kind}`, sessionId, projectId, at, at, origin, detail, deviceKind);
  }

  private drop(entry: PendingAnswer): void {
    const list = this.pending.get(entry.sessionId);
    if (!list) return;
    const index = list.indexOf(entry);
    if (index >= 0) list.splice(index, 1);
    if (list.length === 0) this.pending.delete(entry.sessionId);
  }

  private prune(at: number): void {
    for (const [sessionId, list] of this.pending) {
      // A send under way (a slow launch, a take-over before it) keeps its hash until it settles.
      const kept = list.filter(
        (entry) => !entry.committed || at - entry.createdAt <= MATCH_WINDOW_MS,
      );
      if (kept.length === 0) this.pending.delete(sessionId);
      else if (kept.length !== list.length) this.pending.set(sessionId, kept);
    }
  }

  private guard(event: string, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.log.error(event, { code: codeOf(error) });
    }
  }
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

/** The weekly `answers` object from `answer.*` rows started in `[from, to)`. */
export function readAnswers(db: Db, from: number, to: number): AnswersMetrics {
  const rows = db
    .prepare(
      `SELECT substr(name, ?) AS kind, origin, count(*) AS n FROM metric_events
       WHERE name LIKE ? AND started_at >= ? AND started_at < ? AND origin IN ('hub', 'elsewhere')
       GROUP BY name, origin`,
    )
    .all(ANSWER_PREFIX.length + 1, `${ANSWER_PREFIX}%`, from, to) as Array<{
    kind: string;
    origin: "hub" | "elsewhere";
    n: number;
  }>;
  const byKind = new Map<string, { kind: string; hub: number; elsewhere: number }>();
  for (const kind of ANSWER_KINDS) byKind.set(kind, { kind, hub: 0, elsewhere: 0 });
  for (const row of rows) {
    const entry = byKind.get(row.kind) ?? { kind: row.kind, hub: 0, elsewhere: 0 };
    entry[row.origin] += Number(row.n);
    byKind.set(row.kind, entry);
  }
  const list = [...byKind.values()];
  const dates = weekDates(from);
  const byDay = dates.map((date) => ({
    date,
    hub: 0,
    elsewhere: 0,
    byDevice: { desk: 0, remote: 0, phone: 0 },
  }));
  const stamps = db
    .prepare(
      `SELECT started_at, origin, device_kind FROM metric_events
       WHERE name LIKE ? AND started_at >= ? AND started_at < ? AND origin IN ('hub', 'elsewhere')`,
    )
    .all(`${ANSWER_PREFIX}%`, from, to) as Array<{
    started_at: number;
    origin: "hub" | "elsewhere";
    device_kind: string | null;
  }>;
  for (const row of stamps) {
    const day = byDay[dayIndexOf(dates, row.started_at)];
    if (!day) continue;
    day[row.origin] += 1;
    if (
      row.origin === "hub" &&
      (row.device_kind === "desk" || row.device_kind === "remote" || row.device_kind === "phone")
    ) {
      day.byDevice[row.device_kind] += 1;
    }
  }
  const hub = list.reduce((sum, item) => sum + item.hub, 0);
  const elsewhere = list.reduce((sum, item) => sum + item.elsewhere, 0);
  return {
    hub,
    elsewhere,
    hubSharePct: hub + elsewhere === 0 ? null : round1((100 * hub) / (hub + elsewhere)),
    byKind: list,
    byDay,
  };
}
