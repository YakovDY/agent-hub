/**
 * The reconcile (R4; AD-17, AD-28): on start and on wake the core re-reads every source so each
 * session shows its live state or asleep within 5 s. It never sends a message, launches or
 * resumes anything (INV-6, C10): the only child process is the poller's `claude agents --json`.
 *
 * Order: `reconcile_started` → hold the event bus → registry rescan (cut at
 * `min(500 ms, remaining budget)`) → `pollNow` (one retry `retryDelayMs` after a failure) →
 * probe tick → session hosts (E02 story 3: link every host socket, re-read linked hosts on
 * wake, end vanished hosts; with the remaining budget, run even with no project) → subagents → attention
 * (settle and re-classify open requests, story 3.4) → close waits → `reconciledAt` → `onFinish` (metrics: `core.reconcile`) → release
 * the bus with `resync {reason: "reconcile"}` → `reconcile_finished`. `onBegin` runs right after
 * the hold (metrics: changes of this run count from its start). The registry is scanned before the
 * poll so P1 already sees `origin=plugin` on the reconcile poll; the scan reads files only.
 *
 * Budget and retry delay use the monotonic clock; `reconciledAt` is wall time (display only).
 */
import type { Clock, Stamp } from "./domain/clock.ts";
import { stampOf } from "./domain/clock.ts";
import type { EventBus } from "./events/bus.ts";
import type { Logger } from "./log.ts";
import type { PollFailedSignal, PollSignal } from "./providers/claude/signals.ts";

export type ReconcileTrigger = "start" | "wake";
export type ReconcilePoll = "ok" | "failed" | "skipped";

/** The registry step is cut after this (or the remaining budget, if less). */
export const REGISTRY_STEP_MS = 500;
export const RECONCILE_RETRY_DELAY_MS = 300;
export const RECONCILE_BUDGET_MS = 5000;

export interface ReconcilerOptions {
  bus: Pick<EventBus, "hold" | "release">;
  /** The poller's `pollNow`: one poll with this timeout, delivered to the roster. */
  pollNow: (timeoutMs: number) => Promise<PollSignal | PollFailedSignal | null>;
  /** The Swttch registry's `rescan` (applies through its own `onSignal`). */
  rescanRegistry: () => Promise<unknown>;
  /** The process probe's `tick` (applies through its own `onSignal`). */
  probeTick: () => unknown;
  /**
   * Links session hosts (step "hosts", E02 story 3) with the remaining budget in ms; sends
   * hosts nothing but `hello`.
   */
  reconcileHosts?: (trigger: ReconcileTrigger, remainingMs: number) => Promise<unknown>;
  /**
   * Settles tracked subagents (step "subagents", E04 story 1): sessions no longer live end
   * `session_gone`, `meta.json` `finished` ends `reconciled`. Never sends anything.
   */
  reconcileSubagents?: (trigger: ReconcileTrigger) => void;
  /**
   * Settles the open attention requests (step "attention", E03 story 4, AD-56): rows loaded at
   * boot become `gone` / `answered_elsewhere` by `reconcile` or stay, and every non-host
   * request's channel is re-classified. `poll` says whether the reconcile poll succeeded. Never
   * sends anything.
   */
  reconcileAttention?: (trigger: ReconcileTrigger, poll: ReconcilePoll) => void;
  /** Closes or censors open waits (step "waits", story 1.10). */
  closeWaits?: (trigger: ReconcileTrigger, at: Stamp) => void;
  /** Called after the bus hold with the run's start (metrics: the reconcile origin). */
  onBegin?: (trigger: ReconcileTrigger, at: Stamp) => void;
  /** Called before the bus release (metrics: `core.reconcile` with its duration). */
  onFinish?: (trigger: ReconcileTrigger, startedAt: Stamp, endedAt: Stamp) => void;
  /** False while no project is registered: rescan and poll are skipped. */
  hasProjects: () => boolean;
  clock: Clock;
  sleep: (ms: number) => Promise<void>;
  log: Logger;
  /** Timeout of each reconcile poll (`reconcilePollTimeoutMs`, 2000). */
  pollTimeoutMs: number;
  retryDelayMs?: number;
  budgetMs?: number;
}

export interface ReconcileResult {
  trigger: ReconcileTrigger;
  poll: ReconcilePoll;
  ms: number;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export class Reconciler {
  private readonly options: ReconcilerOptions;
  private running: Promise<ReconcileResult> | null = null;
  private queued: { trigger: ReconcileTrigger; promise: Promise<ReconcileResult | null> } | null =
    null;
  private stopped = false;
  /** Wall ms of the last finished reconcile; null before the first. */
  private lastReconciledAt: number | null = null;

  constructor(options: ReconcilerOptions) {
    this.options = options;
  }

  get reconciledAt(): number | null {
    return this.lastReconciledAt;
  }

  /** True while a run is in progress. */
  get busy(): boolean {
    return this.running !== null;
  }

  /**
   * Runs one reconcile. Single-flight: a call while one runs queues exactly one more run after
   * it (later calls join that queued run) and returns its promise. Resolves with null when
   * stopped before the run started. Never rejects.
   */
  run(trigger: ReconcileTrigger): Promise<ReconcileResult | null> {
    if (this.stopped) return Promise.resolve(null);
    if (this.running) {
      if (!this.queued) {
        const next = () => {
          const queued = this.queued;
          this.queued = null;
          return this.stopped || !queued ? null : this.start(queued.trigger);
        };
        const after = this.running.then(next, next);
        this.queued = { trigger, promise: after };
      }
      return this.queued.promise;
    }
    return this.start(trigger);
  }

  /** No new or queued run starts after this; a run in progress still finishes and releases. */
  stop(): void {
    this.stopped = true;
  }

  private start(trigger: ReconcileTrigger): Promise<ReconcileResult> {
    const run = this.reconcile(trigger).finally(() => {
      if (this.running === run) this.running = null;
    });
    this.running = run;
    return run;
  }

  private async reconcile(trigger: ReconcileTrigger): Promise<ReconcileResult> {
    const { bus, clock, log } = this.options;
    const budgetMs = this.options.budgetMs ?? RECONCILE_BUDGET_MS;
    const started = stampOf(clock);
    const startedMono = started.mono;
    const remaining = () => budgetMs - (clock.mono() - startedMono);
    let poll: ReconcilePoll = "skipped";
    log.info("reconcile_started", { trigger });
    bus.hold();
    this.syncStep("begin", () => this.options.onBegin?.(trigger, started));
    try {
      let projects = false;
      await this.step("projects", () => {
        projects = this.options.hasProjects();
      });
      if (projects) {
        await this.step("registry", () =>
          this.rescanWithin(Math.min(REGISTRY_STEP_MS, remaining())),
        );
        await this.step("poll", async () => {
          poll = await this.pollWithRetry(remaining);
        });
      }
      await this.step("probe", () => {
        this.options.probeTick();
      });
      const reconcileHosts = this.options.reconcileHosts;
      if (reconcileHosts) {
        await this.step("hosts", () => reconcileHosts(trigger, Math.max(0, remaining())));
      }
      await this.step("subagents", () => {
        this.options.reconcileSubagents?.(trigger);
      });
      await this.step("attention", () => {
        this.options.reconcileAttention?.(trigger, poll);
      });
      await this.step("waits", () => {
        this.options.closeWaits?.(trigger, stampOf(clock));
      });
    } finally {
      this.lastReconciledAt = clock.wall();
      this.syncStep("finish", () => this.options.onFinish?.(trigger, started, stampOf(clock)));
      bus.release("reconcile");
    }
    const ms = Math.round(clock.mono() - startedMono);
    log.info("reconcile_finished", { trigger, ms, poll });
    return { trigger, poll, ms };
  }

  /** As `step`, for the synchronous begin and finish calls around the held bus. */
  private syncStep(name: string, fn: () => unknown): void {
    try {
      fn();
    } catch (error) {
      this.options.log.error("reconcile_step_failed", { step: name, name: errorName(error) });
    }
  }

  /** Runs one step; a throw is logged by step name (never by message) and the run goes on. */
  private async step(name: string, fn: () => unknown): Promise<void> {
    try {
      await fn();
    } catch (error) {
      this.options.log.error("reconcile_step_failed", { step: name, name: errorName(error) });
    }
  }

  /** The registry rescan, raced against `capMs`; a late scan still applies when it ends. */
  private async rescanWithin(capMs: number): Promise<void> {
    const scan = Promise.resolve()
      .then(() => this.options.rescanRegistry())
      .then(() => "done" as const);
    // A scan that loses the race must not surface as an unhandled rejection later.
    scan.catch(() => {});
    const outcome = await Promise.race([
      scan,
      this.options.sleep(Math.max(0, capMs)).then(() => "timeout" as const),
    ]);
    if (outcome === "timeout") {
      this.options.log.warn("reconcile_step_timeout", { step: "registry" });
    }
  }

  /**
   * `pollNow` with the reconcile timeout; after a failure, once more `retryDelayMs` later. Each
   * timeout is capped by the remaining budget. A failed poll counts towards `agentsPoll`
   * through the roster as usual, so two failures here set it to `failing`.
   */
  private async pollWithRetry(remaining: () => number): Promise<ReconcilePoll> {
    const { pollNow, pollTimeoutMs, sleep } = this.options;
    const retryDelayMs = this.options.retryDelayMs ?? RECONCILE_RETRY_DELAY_MS;
    const timeout = () => Math.max(1, Math.min(pollTimeoutMs, Math.floor(remaining())));
    const first = await pollNow(timeout());
    if (first === null) return "skipped";
    if (first.kind === "poll") return "ok";
    await sleep(retryDelayMs);
    const second = await pollNow(timeout());
    if (second === null) return "failed";
    return second.kind === "poll" ? "ok" : "failed";
  }
}
