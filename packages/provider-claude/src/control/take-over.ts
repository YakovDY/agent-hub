/**
 * "Continue in hub" take-over (FB-7 part 2; `docs/decisions.md` 2026-12-06): moves an idle,
 * plugin-held session off its Swttch backend so `Launcher.continue` can start a hub host for
 * it. Order: roster idle, route `activity` idle, route `release {interrupt: false}` (Swttch
 * waits for its own turn boundary and stops its CLI before it answers), then confirm the CLI
 * is gone: PID dead, no registry entry lists the session, roster not live. Only then does the
 * launcher run its unchanged holder guard and start.
 *
 * Never two writers and never a kill: the hub does not stop the plugin's CLI or touch its
 * registry entry. On any failure the session stays with PhpStorm. If the PID is dead and the
 * registry no longer lists it but the roster still shows the session live after
 * `DEAD_PID_FALLBACK_MS`, the roster's own gone path ends it (`endDeadPlugin`, which requires
 * the PID to be dead). One take-over per session at a time. Logs: ids, codes, ms; never a
 * token or text (AD-18).
 */
import { ErrorCodes } from "@agent-hub/contract";
import type { Logger } from "@agent-hub/core/internal/log";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import type { ControlRequest } from "../swttch/control.ts";
import type { PluginSendResult } from "../swttch/registry.ts";
import type { PluginRoute } from "./message-router.ts";

/** Exit confirmation: poll the PID, the registry and the roster this long after `release`. */
export const EXIT_CONFIRM_MS = 15_000;
/** How often the exit check looks. */
export const EXIT_POLL_MS = 250;
/** The dead-PID roster fallback applies once the exit wait is this old. */
export const DEAD_PID_FALLBACK_MS = 3_000;

export type TakeOverOutcome =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/** What the take-over reads and calls (the registry, the process probe and the roster). */
export interface TakeOverOptions {
  /** The registry adapter's `send` (pin and action checks are done there). */
  send(
    target: { sessionId: string; pid: number | null },
    request: ControlRequest,
  ): Promise<PluginSendResult>;
  /** The CLI PID of the session's admitted registry entry in the last scan, or null. */
  entryPid(sessionId: string): number | null;
  isAlive(pid: number): boolean;
  /** A registry rescan (its signal updates the roster); failures are ignored. */
  rescan(): Promise<unknown>;
  roster: {
    entry(sessionId: string): { record: SessionRecord } | undefined;
    pluginRoute(sessionId: string): PluginRoute | undefined;
  };
  /** Ends a plugin-held session whose process `pid` is dead through the roster's gone path. */
  endDead(sessionId: string, pid: number): void;
  log: Logger;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  exitConfirmMs?: number;
  exitPollMs?: number;
  deadPidFallbackMs?: number;
}

function reject(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): TakeOverOutcome {
  return details
    ? { ok: false, status, code, message, details }
    : { ok: false, status, code, message };
}

/** The scalar `details` (reason, stage, status) of a rejection, for the log. */
function logDetails(details: Record<string, unknown> | undefined): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(details ?? {})) {
    if (typeof value === "string" || typeof value === "number") out[key] = value;
  }
  return out;
}

const turnRunning = (): TakeOverOutcome =>
  reject(409, ErrorCodes.channelBusy, "A turn is running in the IDE.", { reason: "turn_running" });

const notOffered = (): TakeOverOutcome =>
  reject(422, ErrorCodes.unsupported, "The IDE plugin cannot hand this session over.", {
    reason: "release_not_offered",
  });

export class TakeOver {
  private readonly options: TakeOverOptions;
  private readonly taking = new Set<string>();

  constructor(options: TakeOverOptions) {
    this.options = options;
  }

  /** A take-over of `sessionId` runs now. */
  inProgress(sessionId: string): boolean {
    return this.taking.has(sessionId);
  }

  /**
   * Ok means the plugin's process is gone and the launcher may continue (its own guard still
   * decides). A session that is not live and plugin-held is not this module's business: ok.
   */
  async run(sessionId: string): Promise<TakeOverOutcome> {
    if (this.taking.has(sessionId)) {
      return reject(409, ErrorCodes.channelBusy, "A take-over of this session is running.", {
        reason: "take_over_in_progress",
      });
    }
    this.taking.add(sessionId);
    const started = this.now();
    try {
      const outcome = await this.release(sessionId);
      this.options.log.info("take_over", {
        sessionId,
        outcome: outcome.ok ? "ok" : outcome.code,
        ...(!outcome.ok ? logDetails(outcome.details) : {}),
        ms: this.now() - started,
      });
      return outcome;
    } finally {
      this.taking.delete(sessionId);
    }
  }

  private async release(sessionId: string): Promise<TakeOverOutcome> {
    const { roster } = this.options;
    const record = roster.entry(sessionId)?.record;
    if (!record?.live || record.holder !== "plugin") return { ok: true };
    if (record.state !== "idle") return turnRunning();
    const route = roster.pluginRoute(sessionId);
    if (
      route?.state !== "ok" ||
      route.pinned !== true ||
      !route.actions.includes("release") ||
      !route.actions.includes("activity")
    ) {
      return notOffered();
    }
    const pid = this.options.entryPid(sessionId) ?? record.pid;
    const target = { sessionId, pid };

    const activity = await this.options.send(target, { action: "activity" });
    if (!activity.ok) return this.failed(activity, "activity");
    if (activity.activity === "running" || activity.activity === "awaiting") return turnRunning();
    if (activity.activity !== "idle") {
      return reject(502, ErrorCodes.channelFailed, "The IDE plugin gave no usable answer.", {
        stage: "release",
        reason: "activity",
      });
    }
    // The roster may have moved on while the route answered.
    const again = roster.entry(sessionId)?.record;
    if (!again?.live || again.holder !== "plugin") return { ok: true };
    if (again.state !== "idle") return turnRunning();

    const released = await this.options.send(target, { action: "release", interrupt: false });
    if (!released.ok) return this.failed(released, "release");
    return this.confirmExit(sessionId, pid);
  }

  /** A failed `activity` or `release` call, in the matrix's codes. */
  private failed(result: Extract<PluginSendResult, { ok: false }>, call: string): TakeOverOutcome {
    if (call === "activity" && result.kind !== "busy" && result.kind !== "missing") {
      // No release was sent: the route's state is unknown (a `failing` route is not offered).
      if (result.kind === "failing") return notOffered();
      this.options.log.warn("take_over_call_failed", { call, kind: result.kind });
      return reject(502, ErrorCodes.channelFailed, "The IDE plugin gave no usable answer.", {
        stage: "release",
        reason: "activity",
      });
    }
    switch (result.kind) {
      case "busy":
        return turnRunning();
      case "missing":
      case "failing":
        return notOffered();
      case "timeout":
      case "refused":
        return reject(
          502,
          ErrorCodes.channelFailed,
          "The IDE plugin did not release the session.",
          {
            stage: "release",
            reason: result.kind,
          },
        );
      default:
        this.options.log.warn("take_over_call_failed", { call, kind: result.kind });
        return reject(
          502,
          ErrorCodes.channelFailed,
          "The IDE plugin did not release the session.",
          {
            stage: "release",
            ...(result.kind === "status" && "status" in result && result.status !== undefined
              ? { status: result.status }
              : result.kind === "not_holding"
                ? { status: 404 }
                : {}),
          },
        );
    }
  }

  /** Polls until the PID is dead, the registry does not list the session and the roster is not live. */
  private async confirmExit(sessionId: string, pid: number | null): Promise<TakeOverOutcome> {
    const { roster } = this.options;
    const confirmMs = this.options.exitConfirmMs ?? EXIT_CONFIRM_MS;
    const pollMs = this.options.exitPollMs ?? EXIT_POLL_MS;
    const fallbackMs = this.options.deadPidFallbackMs ?? DEAD_PID_FALLBACK_MS;
    const begun = this.now();
    for (;;) {
      try {
        await this.options.rescan();
      } catch {
        // A failed rescan keeps the last signal.
      }
      const dead = pid === null || !this.options.isAlive(pid);
      const listed = this.options.entryPid(sessionId) !== null;
      const live = roster.entry(sessionId)?.record.live === true;
      if (dead && !listed) {
        if (!live) return { ok: true };
        if (pid !== null && this.now() - begun >= fallbackMs) {
          this.options.endDead(sessionId, pid);
          if (roster.entry(sessionId)?.record.live !== true) return { ok: true };
        }
      }
      if (this.now() - begun >= confirmMs) break;
      await this.sleep(pollMs);
    }
    return reject(502, ErrorCodes.channelFailed, "The IDE plugin's process did not exit.", {
      stage: "exit",
    });
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private sleep(ms: number): Promise<void> {
    return (this.options.sleep ?? ((wait) => new Promise((r) => setTimeout(r, wait))))(ms);
  }
}
