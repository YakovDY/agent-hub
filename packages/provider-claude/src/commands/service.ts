/**
 * FB-24: the session command lists behind `GET /api/v1/sessions/:id/commands`.
 *
 * Sources, best first: the session's own host (a hub-hosted session reports its list after
 * init and replaces it on `commands_changed`); a listing process at the session's recorded
 * cwd (`listing.ts`; one run per cwd at a time, result cached per cwd for about 10 minutes,
 * fetched lazily on the first request); when listing fails, the newest of the stale listing
 * and the last list a hosted session with the same cwd reported; else an empty list.
 *
 * FB-84: a run tries twice (5 s, then 15 s, each attempt with its own process and abort) before
 * it counts as failed, so one slow start under load no longer hides the lists; callers that
 * joined the run share the outcome and the 30 s back-off starts only after the retry failed.
 * The whole run (at most 20 s) must fit the gateway's `commands.list`/`models.list` limit.
 *
 * Memory only: the lists hold private skill names and descriptions (AD-18), so nothing here
 * stores, logs or counts anything but sizes and sources.
 */
import type { SessionCommands, SessionCommandsSource } from "@agent-hub/contract";
import type { Logger } from "@agent-hub/platform/log";
import {
  type CommandsFrame,
  type HostSlashCommand,
  parseSlashCommands,
} from "@agent-hub/session-host/protocol";
import { deriveCommands } from "./derive.ts";
import type { ListCommands, ListingSessions } from "./listing.ts";

export const COMMANDS_LISTING_TIMEOUT_MS = 5_000;
/** FB-84: the second attempt of a failed run; the worst case of a run is the sum of both. */
export const COMMANDS_LISTING_RETRY_TIMEOUT_MS = 15_000;
/**
 * FB-84: after an attempt failed, the run waits this long for its aborted process to end before
 * the retry starts, so two `claude` processes rarely live side by side. The worst case of a run
 * is 5 + 2 + 15 s = 22 s, inside the gateway's 25 s `commands.list` / `models.list` limit.
 */
export const COMMANDS_ABORT_SETTLE_MS = 2_000;
export const COMMANDS_CACHE_TTL_MS = 10 * 60_000;
/** After a failed listing the same cwd is not tried again for this long. */
export const COMMANDS_FAILURE_BACKOFF_MS = 30_000;
/** Most cwds kept in each memory map. */
const CWDS_MAX = 200;

interface Held {
  items: HostSlashCommand[];
  terminalOnly: string[] | null;
  fetchedAt: number;
}

export interface CommandsServiceOptions {
  /** The session's recorded cwd; null for a session the roster does not know. */
  cwdOf: (sessionId: string) => string | null;
  /** The session has a live host link. */
  hostAlive: (sessionId: string) => boolean;
  list: ListCommands;
  listing: ListingSessions;
  log: Logger;
  /** A hosted session's list was replaced (`session.commands.changed`). */
  onChanged: (sessionId: string, fetchedAt: number) => void;
  /** FB-84: the project id of a root, for the failure log (never the path); null when unknown. */
  projectIdOf?: (cwd: string) => string | null;
  timeoutMs?: number;
  retryTimeoutMs?: number;
  abortSettleMs?: number;
  ttlMs?: number;
  now?: () => number;
}

function toTime(ms: number): string {
  return new Date(ms).toISOString();
}

function capped<T>(map: Map<string, T>): void {
  while (map.size > CWDS_MAX) {
    const oldest = map.keys().next();
    if (oldest.done) return;
    map.delete(oldest.value);
  }
}

/** FB-84: an explicit retry lists again at once (no back-off, no cache), still joining a run. */
export interface ListOptions {
  refresh?: boolean;
  /**
   * FB-95: list with the project's own settings (its hooks and MCP servers run). Absent or false
   * for a folder the user has not trusted: only the user's settings load. A session's own folder
   * is always listed in full.
   */
  full?: boolean;
}

/** The cache key: the folder and how it is listed (the two lists differ in project skills). */
const keyOf = (cwd: string, full: boolean): string => `${full ? "full" : "user"}:${cwd}`;

export class SessionCommandsService {
  private readonly options: CommandsServiceOptions;
  private readonly now: () => number;
  private readonly hosted = new Map<string, Held>();
  /** The last list a hosted session reported, by cwd (the listing's fallback). */
  private readonly lastHostedByCwd = new Map<string, Held>();
  private readonly listed = new Map<string, Held>();
  private readonly inFlight = new Map<string, Promise<Held | null>>();
  private readonly failedUntil = new Map<string, number>();
  /** `stop()` was called: no attempt runs or starts any more (core shutdown). */
  private stopped = false;
  /** Aborts of the attempts running now. */
  private readonly active = new Set<() => void>();

  constructor(options: CommandsServiceOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /**
   * Core shutdown (FB-84): aborts the running attempt and resolves it as failed, skips the retry
   * and refuses new runs, so a hung listing never delays the shutdown or spawns a new `claude`.
   */
  stop(): void {
    this.stopped = true;
    for (const abort of [...this.active]) abort();
  }

  /** A `commands` frame from a session's host: replaces that session's list. */
  hostReported(sessionId: string, frame: CommandsFrame): void {
    const held: Held = {
      items: frame.commands,
      terminalOnly: frame.terminalOnly,
      fetchedAt: this.now(),
    };
    this.hosted.set(sessionId, held);
    const cwd = this.options.cwdOf(sessionId);
    if (cwd !== null) {
      this.lastHostedByCwd.delete(cwd);
      this.lastHostedByCwd.set(cwd, held);
      capped(this.lastHostedByCwd);
    }
    this.options.log.info("session_commands", {
      sessionId,
      source: "host",
      count: held.items.length,
    });
    this.options.onChanged(sessionId, held.fetchedAt);
  }

  /** The session's host ended: its own list goes (the cwd fallback stays). */
  forget(sessionId: string): void {
    this.hosted.delete(sessionId);
  }

  /** The commands of a session, or null when the roster does not know it. */
  async get(sessionId: string, options: ListOptions = {}): Promise<SessionCommands | null> {
    const cwd = this.options.cwdOf(sessionId);
    if (cwd === null) return null;
    const hosted = this.hosted.get(sessionId);
    if (hosted !== undefined && this.options.hostAlive(sessionId)) {
      return this.answer("host", hosted);
    }
    return this.forCwd(cwd, options.refresh === true, true);
  }

  /**
   * FB-45: the commands at a folder with no session yet (a project root, for the launch form):
   * the same per-cwd cache, listing run and hosted fallback as a session without a live host.
   */
  async getByCwd(cwd: string, options: ListOptions = {}): Promise<SessionCommands> {
    return this.forCwd(cwd, options.refresh === true, options.full === true);
  }

  private async forCwd(cwd: string, refresh: boolean, full: boolean): Promise<SessionCommands> {
    const cached = this.listed.get(keyOf(cwd, full));
    if (
      !refresh &&
      cached !== undefined &&
      this.now() - cached.fetchedAt < (this.options.ttlMs ?? COMMANDS_CACHE_TTL_MS)
    ) {
      return this.answer("cache", cached);
    }
    const fresh = await this.listNow(cwd, refresh, full);
    if (fresh.held !== null) return this.answer(fresh.ran ? "listing" : "cache", fresh.held);
    // A stale but good list beats none (FB-84); the newer of it and a hosted session's list.
    const fallback = this.lastHostedByCwd.get(cwd);
    const best =
      fallback !== undefined && (!cached || fallback.fetchedAt > cached.fetchedAt)
        ? fallback
        : cached;
    if (best !== undefined) return this.answer("cache", best);
    return { source: "none", fetchedAt: null, commands: [] };
  }

  private answer(source: SessionCommandsSource, held: Held): SessionCommands {
    return {
      source,
      fetchedAt: toTime(held.fetchedAt),
      commands: deriveCommands(held.items, held.terminalOnly),
    };
  }

  /** One listing run per cwd at a time; callers that join a running one share its result. */
  private async listNow(
    cwd: string,
    refresh: boolean,
    full: boolean,
  ): Promise<{ held: Held | null; ran: boolean }> {
    const key = keyOf(cwd, full);
    const running = this.inFlight.get(key);
    if (running !== undefined) return { held: await running, ran: true };
    if (this.stopped) return { held: null, ran: false };
    const backoff = this.failedUntil.get(key);
    if (backoff !== undefined) {
      if (backoff > this.now() && !refresh) return { held: null, ran: false };
      this.failedUntil.delete(key);
    }
    const run = this.run(cwd, full);
    this.inFlight.set(key, run);
    try {
      return { held: await run, ran: true };
    } finally {
      this.inFlight.delete(key);
    }
  }

  /** A run: one attempt, and one retry with a longer limit when it timed out or errored. */
  private async run(cwd: string, full: boolean): Promise<Held | null> {
    const { options } = this;
    const limits = [
      options.timeoutMs ?? COMMANDS_LISTING_TIMEOUT_MS,
      options.retryTimeoutMs ?? COMMANDS_LISTING_RETRY_TIMEOUT_MS,
    ];
    for (const [index, limit] of limits.entries()) {
      if (this.stopped) return null;
      const held = await this.attempt(cwd, full, limit, index + 1, index < limits.length - 1);
      if (held !== null) return held;
    }
    if (this.stopped) return null;
    this.failedUntil.set(keyOf(cwd, full), this.now() + COMMANDS_FAILURE_BACKOFF_MS);
    capped(this.failedUntil);
    return null;
  }

  private async attempt(
    cwd: string,
    full: boolean,
    limitMs: number,
    attempt: number,
    settleAfter: boolean,
  ): Promise<Held | null> {
    const { options } = this;
    const id = options.listing.register();
    const controller = new AbortController();
    const started = this.now();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), limitMs);
    });
    let stopNow: () => void = () => {};
    const stopped = new Promise<"stopped">((resolve) => {
      stopNow = () => {
        controller.abort();
        resolve("stopped");
      };
    });
    this.active.add(stopNow);
    const running = options.list(cwd, id, controller.signal, full).then(
      (raw) => ({ raw }),
      () => "error" as const,
    );
    try {
      const outcome = await Promise.race([running, timeout, stopped]);
      if (outcome === "timeout" || outcome === "error" || outcome === "stopped") {
        controller.abort();
        if (outcome !== "stopped") {
          options.log.warn("commands_listing_failed", {
            reason: outcome,
            attempt,
            projectId: options.projectIdOf?.(cwd) ?? null,
          });
          // The aborted process gets a moment to end before a retry starts its own.
          if (settleAfter && !this.stopped) await this.settle(running);
        }
        return null;
      }
      const held: Held = {
        items: parseSlashCommands(outcome.raw),
        terminalOnly: null,
        fetchedAt: this.now(),
      };
      this.listed.delete(keyOf(cwd, full));
      this.listed.set(keyOf(cwd, full), held);
      capped(this.listed);
      options.log.info("commands_listed", {
        source: "listing",
        count: held.items.length,
        ms: this.now() - started,
        attempt,
      });
      return held;
    } finally {
      this.active.delete(stopNow);
      clearTimeout(timer);
      options.listing.finish(id);
    }
  }

  /** Waits for an aborted attempt to end, at most `abortSettleMs`. */
  private async settle(running: Promise<unknown>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.options.abortSettleMs ?? COMMANDS_ABORT_SETTLE_MS);
    });
    try {
      await Promise.race([running, limit]);
    } finally {
      clearTimeout(timer);
    }
  }
}
