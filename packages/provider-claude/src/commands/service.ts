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
import {
  type CommandsFrame,
  type HostSlashCommand,
  parseSlashCommands,
} from "@agent-hub/contract/host";
import type { Logger } from "@agent-hub/core/internal/log";
import { deriveCommands } from "./derive.ts";
import type { ListCommands, ListingSessions } from "./listing.ts";

export const COMMANDS_LISTING_TIMEOUT_MS = 5_000;
/** FB-84: the second attempt of a failed run; the worst case of a run is the sum of both. */
export const COMMANDS_LISTING_RETRY_TIMEOUT_MS = 15_000;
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

export class SessionCommandsService {
  private readonly options: CommandsServiceOptions;
  private readonly now: () => number;
  private readonly hosted = new Map<string, Held>();
  /** The last list a hosted session reported, by cwd (the listing's fallback). */
  private readonly lastHostedByCwd = new Map<string, Held>();
  private readonly listed = new Map<string, Held>();
  private readonly inFlight = new Map<string, Promise<Held | null>>();
  private readonly failedUntil = new Map<string, number>();

  constructor(options: CommandsServiceOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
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
  async get(sessionId: string): Promise<SessionCommands | null> {
    const cwd = this.options.cwdOf(sessionId);
    if (cwd === null) return null;
    const hosted = this.hosted.get(sessionId);
    if (hosted !== undefined && this.options.hostAlive(sessionId)) {
      return this.answer("host", hosted);
    }
    return this.forCwd(cwd);
  }

  /**
   * FB-45: the commands at a folder with no session yet (a project root, for the launch form):
   * the same per-cwd cache, listing run and hosted fallback as a session without a live host.
   */
  async getByCwd(cwd: string): Promise<SessionCommands> {
    return this.forCwd(cwd);
  }

  private async forCwd(cwd: string): Promise<SessionCommands> {
    const cached = this.listed.get(cwd);
    if (
      cached !== undefined &&
      this.now() - cached.fetchedAt < (this.options.ttlMs ?? COMMANDS_CACHE_TTL_MS)
    ) {
      return this.answer("cache", cached);
    }
    const fresh = await this.listNow(cwd);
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
  private async listNow(cwd: string): Promise<{ held: Held | null; ran: boolean }> {
    const running = this.inFlight.get(cwd);
    if (running !== undefined) return { held: await running, ran: true };
    const backoff = this.failedUntil.get(cwd);
    if (backoff !== undefined) {
      if (backoff > this.now()) return { held: null, ran: false };
      this.failedUntil.delete(cwd);
    }
    const run = this.run(cwd);
    this.inFlight.set(cwd, run);
    try {
      return { held: await run, ran: true };
    } finally {
      this.inFlight.delete(cwd);
    }
  }

  /** A run: one attempt, and one retry with a longer limit when it timed out or errored. */
  private async run(cwd: string): Promise<Held | null> {
    const { options } = this;
    const limits = [
      options.timeoutMs ?? COMMANDS_LISTING_TIMEOUT_MS,
      options.retryTimeoutMs ?? COMMANDS_LISTING_RETRY_TIMEOUT_MS,
    ];
    for (const [index, limit] of limits.entries()) {
      const held = await this.attempt(cwd, limit, index + 1);
      if (held !== null) return held;
    }
    this.failedUntil.set(cwd, this.now() + COMMANDS_FAILURE_BACKOFF_MS);
    capped(this.failedUntil);
    return null;
  }

  private async attempt(cwd: string, limitMs: number, attempt: number): Promise<Held | null> {
    const { options } = this;
    const id = options.listing.register();
    const controller = new AbortController();
    const started = this.now();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), limitMs);
    });
    try {
      const outcome = await Promise.race([
        options.list(cwd, id, controller.signal).then(
          (raw) => ({ raw }),
          () => "error" as const,
        ),
        timeout,
      ]);
      if (outcome === "timeout" || outcome === "error") {
        controller.abort();
        options.log.warn("commands_listing_failed", {
          reason: outcome,
          attempt,
          projectId: options.projectIdOf?.(cwd) ?? null,
        });
        return null;
      }
      const held: Held = {
        items: parseSlashCommands(outcome.raw),
        terminalOnly: null,
        fetchedAt: this.now(),
      };
      this.listed.delete(cwd);
      this.listed.set(cwd, held);
      capped(this.listed);
      options.log.info("commands_listed", {
        source: "listing",
        count: held.items.length,
        ms: this.now() - started,
        attempt,
      });
      return held;
    } finally {
      clearTimeout(timer);
      options.listing.finish(id);
    }
  }
}
