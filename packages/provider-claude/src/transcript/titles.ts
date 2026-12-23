/**
 * FB-5: the Agent SDK's session title (`customTitle`) read one session at a time
 * through `getSessionInfo({dir})`, and the refresher that keeps them current. Values are
 * memory only: they enter the reducer as a `TitleSignal` and never reach the store or a log
 * line (logs carry ids, counts and error names). `dir` is always the session's stored `cwd`;
 * `firstPrompt` is never read. The SDK is imported lazily on the first read.
 */
import { isAbsolute } from "node:path";
import {
  type Clock,
  stampOf,
  systemClock,
  systemTimers,
  type Timers,
} from "@agent-hub/platform/clock";
import type { Logger } from "@agent-hub/platform/log";
import type { TitleSignal } from "../signals.ts";
import { titleText } from "./history.ts";

export interface SessionTitles {
  customTitle: string | null;
  /** FB-113: the timestamp of the transcript's first row (SDK `createdAt`), epoch ms. */
  createdAt?: number;
}

/** The SDK call this module needs. */
export type GetSessionInfoFn = (sessionId: string, options: { dir: string }) => Promise<unknown>;

function lazyGetSessionInfo(): GetSessionInfoFn {
  let loaded: Promise<GetSessionInfoFn> | null = null;
  return async (sessionId, options) => {
    loaded ??= import("@anthropic-ai/claude-agent-sdk").then(
      (sdk) => sdk.getSessionInfo as unknown as GetSessionInfoFn,
    );
    const fn = await loaded.catch((error: unknown) => {
      loaded = null;
      throw error;
    });
    return fn(sessionId, options);
  };
}

/**
 * The titles of one session, or null when the SDK has no such session (`undefined`). Only
 * `customTitle` and `createdAt` are read (SDK `summary` is the last prompt when no title exists: never a
 * title); throws on a bad `dir` or an SDK failure.
 */
export async function readSessionTitles(
  sessionId: string,
  dir: string,
  getSessionInfo: GetSessionInfoFn = lazyGetSessionInfo(),
): Promise<SessionTitles | null> {
  if (typeof dir !== "string" || dir.length === 0 || !isAbsolute(dir)) {
    throw new TypeError("getSessionInfo needs an absolute dir");
  }
  const info = await getSessionInfo(sessionId, { dir });
  if (info === null || info === undefined || typeof info !== "object") return null;
  const source = info as Record<string, unknown>;
  const { createdAt } = source;
  return {
    customTitle: titleText(source.customTitle),
    ...(typeof createdAt === "number" && createdAt > 0 && createdAt <= 8.64e15
      ? { createdAt }
      : {}),
  };
}

export const TITLE_DEBOUNCE_MS = 3_000;
export const TITLE_SWEEP_MS = 5 * 60_000;
export const TITLE_CONCURRENCY = 2;

export interface TitleRefresherOptions {
  /** The session's stored `cwd`, or null when the hub does not know the session. */
  cwdOf: (sessionId: string) => string | null;
  /** Live sessions, for the periodic sweep. */
  liveIds: () => string[];
  onSignal: (signal: TitleSignal) => void;
  read?: (sessionId: string, dir: string) => Promise<SessionTitles | null>;
  /**
   * FB-72: the model of the session's transcript (an id, memory only); a failure leaves the
   * model as it was. Read with the title so one debounce serves both.
   */
  readModel?: (sessionId: string, dir: string) => Promise<string | null>;
  /** FB-72: the effort of the transcript's latest assistant row (a level name, memory only). */
  readEffort?: (sessionId: string, dir: string) => Promise<string | null>;
  log?: Logger;
  clock?: Clock;
  timers?: Timers;
  debounceMs?: number;
  sweepMs?: number;
  concurrency?: number;
}

/** Debounced, concurrency-limited title reads; results become `TitleSignal`s. */
export class TitleRefresher {
  private readonly o: TitleRefresherOptions;
  private readonly read: (sessionId: string, dir: string) => Promise<SessionTitles | null>;
  private readonly clock: Clock;
  private readonly timers: Timers;
  private readonly pending = new Map<string, unknown>();
  private readonly queue: string[] = [];
  private readonly queued = new Set<string>();
  private readonly inFlight = new Set<string>();
  private readonly again = new Set<string>();
  private sweepHandle: unknown = null;
  private stopped = false;

  constructor(options: TitleRefresherOptions) {
    this.o = options;
    this.read = options.read ?? ((id, dir) => readSessionTitles(id, dir));
    this.clock = options.clock ?? systemClock;
    this.timers = options.timers ?? systemTimers;
  }

  /** Starts the periodic sweep of live sessions. */
  start(): void {
    if (this.stopped || this.sweepHandle !== null) return;
    const every = this.o.sweepMs ?? TITLE_SWEEP_MS;
    const tick = () => {
      if (this.stopped) return;
      for (const id of this.o.liveIds()) this.want(id);
      this.sweepHandle = this.timers.set(tick, every);
    };
    this.sweepHandle = this.timers.set(tick, every);
  }

  /** Asks for a read of one session, debounced per session. */
  want(sessionId: string): void {
    if (this.stopped) return;
    const old = this.pending.get(sessionId);
    if (old !== undefined) this.timers.clear(old);
    this.pending.set(
      sessionId,
      this.timers.set(() => {
        this.pending.delete(sessionId);
        this.enqueue(sessionId);
      }, this.o.debounceMs ?? TITLE_DEBOUNCE_MS),
    );
  }

  /** Boot: reads every given session without the debounce. */
  boot(sessionIds: readonly string[]): void {
    for (const id of sessionIds) this.enqueue(id);
  }

  stop(): void {
    this.stopped = true;
    for (const handle of this.pending.values()) this.timers.clear(handle);
    this.pending.clear();
    this.queue.length = 0;
    this.queued.clear();
    if (this.sweepHandle !== null) this.timers.clear(this.sweepHandle);
    this.sweepHandle = null;
  }

  private enqueue(sessionId: string): void {
    if (this.stopped) return;
    if (this.inFlight.has(sessionId)) {
      this.again.add(sessionId);
      return;
    }
    if (this.queued.has(sessionId)) return;
    this.queued.add(sessionId);
    this.queue.push(sessionId);
    this.pump();
  }

  private pump(): void {
    const limit = this.o.concurrency ?? TITLE_CONCURRENCY;
    while (!this.stopped && this.inFlight.size < limit) {
      const id = this.queue.shift();
      if (id === undefined) return;
      this.queued.delete(id);
      this.inFlight.add(id);
      void this.run(id);
    }
  }

  private async run(sessionId: string): Promise<void> {
    try {
      const dir = this.o.cwdOf(sessionId);
      if (dir === null) return;
      const titles = await this.read(sessionId, dir);
      let model: string | null | undefined;
      if (this.o.readModel) {
        try {
          model = await this.o.readModel(sessionId, dir);
        } catch (error) {
          this.o.log?.warn("model_read_failed", {
            sessionId,
            name: error instanceof Error ? error.name : "unknown",
          });
        }
      }
      let effort: string | null | undefined;
      if (this.o.readEffort) {
        try {
          effort = await this.o.readEffort(sessionId, dir);
        } catch {
          // The effort stays as it was.
        }
      }
      if ((titles === null && model === undefined && effort === undefined) || this.stopped) return;
      this.o.onSignal({
        kind: "title",
        sessionId,
        customTitle: titles?.customTitle ?? null,
        ...(titles?.createdAt !== undefined ? { createdAt: titles.createdAt } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(effort !== undefined ? { effort } : {}),
        at: stampOf(this.clock),
      });
    } catch (error) {
      this.o.log?.warn("title_read_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    } finally {
      this.inFlight.delete(sessionId);
      if (this.again.delete(sessionId)) this.enqueue(sessionId);
      this.pump();
    }
  }
}
