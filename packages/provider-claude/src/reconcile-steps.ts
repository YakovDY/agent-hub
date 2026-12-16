/**
 * The Claude share of the reconcile (R4; AD-17, AD-28, FB-49 P4): what the core's `Reconciler`
 * used to run itself. Order: registry rescan (cut at `min(500 ms, remaining budget)`), `pollNow`
 * (one retry `retryDelayMs` after a failure), process probe, session hosts (E02 story 3: link
 * every host socket, re-read linked hosts on wake, end vanished hosts; with the remaining
 * budget, run even with no project). The registry is scanned before the poll so the first poll
 * already sees `origin=plugin`; the scan reads files only. The core settles subagents, attention
 * and waits after this, and holds the bus around the whole run.
 *
 * Budget and retry delay use the monotonic clock. Returns whether the poll succeeded, which the
 * core's attention settle needs (`ReconcilePoll`).
 */
import type { Clock } from "@agent-hub/core/internal/domain/clock";
import type { Logger } from "@agent-hub/core/internal/log";
import type { ReconcilePoll, ReconcileTrigger } from "@agent-hub/core/internal/reconcile";
import type { PollFailedSignal, PollSignal } from "./signals.ts";

/** The registry step is cut after this (or the remaining budget, if less). */
export const REGISTRY_STEP_MS = 500;
export const RECONCILE_RETRY_DELAY_MS = 300;

export interface ReconcileStepsOptions {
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
  /** False while no project is registered: rescan and poll are skipped. */
  hasProjects: () => boolean;
  clock: Clock;
  sleep: (ms: number) => Promise<void>;
  log: Logger;
  /** Timeout of each reconcile poll (`reconcilePollTimeoutMs`, 2000). */
  pollTimeoutMs: number;
  retryDelayMs?: number;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export class ClaudeReconcileSteps {
  private readonly options: ReconcileStepsOptions;

  constructor(options: ReconcileStepsOptions) {
    this.options = options;
  }

  /** Runs the steps within `budgetMs`; never rejects (a failing step is logged by name). */
  async run(trigger: ReconcileTrigger, budgetMs: number): Promise<ReconcilePoll> {
    const { clock } = this.options;
    const startedMono = clock.mono();
    const remaining = () => budgetMs - (clock.mono() - startedMono);
    let poll: ReconcilePoll = "skipped";
    let projects = false;
    await this.step("projects", () => {
      projects = this.options.hasProjects();
    });
    if (projects) {
      await this.step("registry", () => this.rescanWithin(Math.min(REGISTRY_STEP_MS, remaining())));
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
    return poll;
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
