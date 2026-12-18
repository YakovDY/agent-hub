/**
 * The host watcher (E02 story 3; AD-44, spine AD-17): finds session hosts again after a core
 * restart, a dropped link or a wake, and ends the ones that are gone.
 *
 * - **Triggers.** `fs.watch(hostsDir)` and a 10 s rescan connect every `<sessionId>.sock` that
 *   has no link, no connect in flight and no launch in flight (the launcher links its own
 *   hosts). Row HL5: after `link_lost {hostAlive: true}` the watcher retries every 1 s while
 *   `kill(hostPid, 0)` succeeds; when the host is gone it applies HL4 and ends the host record
 *   (`link_lost`).
 * - **Stale sockets.** Two refused connections in a row (at least 1 s apart) and no process
 *   `agent-hub-host <first 8 of the id>` in `ps -A -o pid=,command=`: the file is unlinked, HL4
 *   applied and the row closed (`stale_socket`). With such a process alive the file is kept and
 *   retried.
 * - **Reconcile step `hosts`.** `start`: connect every socket in parallel within
 *   `min(1000 ms, budget)`. `wake`: re-read every linked host (the protocol has no state query,
 *   so `ready` is the re-read: close the link without a signal and connect again, retrying
 *   `busy` every 100 ms within the budget), then the start scan. Both then close every open
 *   host record whose host has no link, no socket or a dead `host_pid`, and no matching process
 *   (`vanished`, with HL4 for its session).
 *
 * FB-82 X8, win32 (pipes): there are no socket files to list or watch. The ids and addresses are
 * the open host records (`host/<id>`: pid and pipe name); `fs.watch` is not used, every open
 * record is scanned, a refused or absent record is judged by the host's identity (never `ps`),
 * and a host without a record is not discovered and nothing of it is touched. Every connect
 * proves the host token first.
 *
 * The watcher sends hosts nothing but `hello` (C10, INV-6) and never kills one (AD-47). Logs
 * carry ids, codes, counts and durations only (C9).
 */
import { execFile } from "node:child_process";
import { type FSWatcher, readdirSync, watch } from "node:fs";
import { join } from "node:path";
import { HostSessionId, hostSocketName } from "@agent-hub/contract/host";
import { type Clock, stampOf, systemClock } from "@agent-hub/core/internal/domain/clock";
import type { Logger } from "@agent-hub/core/internal/log";
import { ipc as defaultIpc, type Ipc } from "@agent-hub/platform/ipc";
import {
  identify as defaultIdentify,
  startTimeOf as defaultStartTimeOf,
  type Identity,
} from "@agent-hub/platform/lifecycle";
import { osKind } from "@agent-hub/platform/os";
import { isAlive as defaultIsAlive } from "../process-probe.ts";
import type { HostSignal } from "../signals.ts";
import { type HostLinks, LinkError } from "./link.ts";

export const HOST_RESCAN_MS = 10_000;
export const HOST_RETRY_MS = 1_000;
/** Two refusals count as "in a row" only this far apart. */
export const HOST_REFUSED_GAP_MS = 1_000;
export const HOST_BUSY_RETRY_MS = 100;
/** The start step's connect budget (or the remaining reconcile budget, if less). */
export const HOST_START_CONNECT_MS = 1_000;
const SCAN_DEBOUNCE_MS = 50;
const REFUSED_RETRY_SLACK_MS = 50;
const PS_TIMEOUT_MS = 2_000;
const PS_MAX_BUFFER = 8 * 1024 * 1024;
const SOCKET_SUFFIX = ".sock";

/** An open host record (plugin storage key `host/<id>`), as far as the watcher reads it. */
export interface OpenHost {
  sessionId: string;
  hostPid: number;
  /** The host process's start time; null for a record of the previous build. */
  startTime?: string | null;
  /** Where the host listens (a pipe name on win32, where the record is the only address). */
  socketPath?: string;
}

export type ExitReasonOfRow = "link_lost" | "stale_socket" | "vanished";

export interface HostWatcherOptions {
  hostsDir: string;
  /** FB-82 X8: the endpoints (default: the process's own). On pipes the records give the ids and addresses. */
  ipc?: Ipc;
  links: HostLinks;
  /** Applies a host signal through the roster sink (HL4 here). */
  onSignal: (signal: HostSignal) => void;
  /** Deletes the session's host record (its storage key). */
  endHost: (sessionId: string, reason: ExitReasonOfRow, at: number) => void;
  /** The open host records. */
  openHosts: () => OpenHost[];
  /** A launch for this session is in flight (the launcher links its own host). */
  isLaunching: (sessionId: string) => boolean;
  /**
   * The roster holds the session (after HL1). A host whose `ready` named a session the roster
   * refused (its cwd under no registered root) is unlinked again, so it does not hold the
   * host's one slot unseen; the next rescan tries again. Default: always known.
   */
  known?: (sessionId: string) => boolean;
  log: Logger;
  isAlive?: (pid: number) => boolean;
  /** Whose process is on a pid (default: the platform's start-time identity). */
  identify?: (record: { pid: number; startTime: string | null }) => Promise<Identity>;
  /** The start time of a pid (default: the platform's); null when unreadable. */
  startTimeOf?: (pid: number) => Promise<string | null>;
  /** Gives a record without a start time the one read (a no-op when the record changed). */
  backfillStartTime?: (sessionId: string, hostPid: number, startTime: string) => void;
  /** The OS the checks run for: win32 has no `ps` title to look for. Default: the `ipc`'s (pipes: win32). */
  platform?: string;
  /**
   * First-8 id prefixes of the running `agent-hub-host <first 8>` processes; null when `ps`
   * failed (the watcher then keeps every file).
   */
  hostProcesses?: () => Promise<Set<string> | null>;
  clock?: Clock;
  /** False in tests that drive scans themselves. */
  watchDir?: boolean;
  timings?: Partial<{
    rescanMs: number;
    retryMs: number;
    refusedGapMs: number;
    busyRetryMs: number;
    startConnectMs: number;
  }>;
}

type ConnectResult =
  | "linked"
  | "skipped"
  | "absent"
  | "refused"
  | "stale"
  | "busy"
  | "unknown"
  | "failed";

/** The id prefix the host puts in its process title. */
export function titlePrefix(sessionId: string): string {
  return sessionId.slice(0, 8);
}

/** Id prefixes of `agent-hub-host <first 8>` lines in `ps -A -o pid=,command=` output. */
export function parseHostProcesses(stdout: string): Set<string> {
  const found = new Set<string>();
  for (const line of stdout.split("\n")) {
    const match = /^\s*\d+\s+agent-hub-host ([A-Za-z0-9_-]{1,8})(?:\s|$)/.exec(line);
    if (match?.[1] !== undefined) found.add(match[1]);
  }
  return found;
}

/** `ps -A -o pid=,command=` → the running hosts' id prefixes (null when `ps` failed). */
export function psHostProcesses(): Promise<Set<string> | null> {
  return new Promise((resolve) => {
    execFile(
      "ps",
      ["-A", "-o", "pid=,command="],
      { timeout: PS_TIMEOUT_MS, maxBuffer: PS_MAX_BUFFER },
      (error, stdout) => resolve(error ? null : parseHostProcesses(String(stdout))),
    );
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export class HostWatcher {
  private readonly options: HostWatcherOptions;
  private readonly clock: Clock;
  private readonly ipc: Ipc;
  private readonly inFlight = new Set<string>();
  /** Refused connects in a row per session, with the wall time of the last counted one. */
  private readonly refusals = new Map<string, { count: number; at: number }>();
  /** HL5 retry loops by session. */
  private readonly retries = new Map<string, NodeJS.Timeout>();
  /** Sessions whose connect failure code was already logged (logged once per code). */
  private readonly warned = new Map<string, string>();
  private fsWatcher: FSWatcher | null = null;
  private rescanTimer: NodeJS.Timeout | null = null;
  private scanTimer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  private stopped = false;

  constructor(options: HostWatcherOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
    this.ipc = options.ipc ?? defaultIpc;
    // HL5 needs no `start`: a link lost during `reconcile(start)` is retried at once.
    this.unsubscribe = options.links.onLinkLost((sessionId, hostPid, hostAlive) => {
      if (hostAlive && hostPid !== null) this.startRetry(sessionId, hostPid);
    });
  }

  private timing(name: keyof NonNullable<HostWatcherOptions["timings"]>, fallback: number) {
    return this.options.timings?.[name] ?? fallback;
  }

  private isAlive(pid: number): boolean {
    return (this.options.isAlive ?? defaultIsAlive)(pid);
  }

  private hostProcesses(): Promise<Set<string> | null> {
    return (this.options.hostProcesses ?? psHostProcesses)();
  }

  /** win32 has no `ps` title to look for: the open record's identity decides. */
  private get byIdentity(): boolean {
    return osKind(this.options.platform ?? (this.ipc.pipes ? "win32" : undefined)) === "win32";
  }

  /**
   * Where the session's host listens: `<hostsDir>/<id>.sock`, or on pipes the open record's
   * name (a host without a record is not discovered, so nothing is touched for it).
   */
  private socketPath(sessionId: string): string {
    if (this.ipc.pipes) {
      const row = this.options.openHosts().find((host) => host.sessionId === sessionId);
      return row?.socketPath ?? "";
    }
    return join(this.options.hostsDir, hostSocketName(sessionId));
  }

  /** Starts the directory watch and the 10 s rescan. */
  start(): void {
    if (this.stopped) return;
    // Pipes have no directory to watch: the records and the rescan find the hosts.
    if (this.options.watchDir !== false && !this.ipc.pipes) {
      try {
        this.fsWatcher = watch(this.options.hostsDir, () => this.scanSoon());
        this.fsWatcher.on("error", (error: NodeJS.ErrnoException) => {
          this.options.log.warn("host_watch_failed", { code: error.code ?? "unknown" });
        });
      } catch (error) {
        this.options.log.warn("host_watch_failed", {
          code: (error as NodeJS.ErrnoException).code ?? "unknown",
        });
      }
    }
    this.rescanTimer = setInterval(
      () => void this.rescan(),
      this.timing("rescanMs", HOST_RESCAN_MS),
    );
    this.rescanTimer.unref();
  }

  /** Stops every trigger; connects in flight finish (the links close with `closeAll`). */
  stop(): void {
    this.stopped = true;
    this.fsWatcher?.close();
    this.fsWatcher = null;
    if (this.rescanTimer) clearInterval(this.rescanTimer);
    if (this.scanTimer) clearTimeout(this.scanTimer);
    for (const timer of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Session ids of the socket files in `hostsDir` (on pipes: of the open host records). */
  socketIds(): string[] {
    if (this.ipc.pipes) {
      return this.options.openHosts().map((host) => host.sessionId);
    }
    let names: string[];
    try {
      names = readdirSync(this.options.hostsDir);
    } catch (error) {
      this.options.log.warn("host_scan_failed", {
        code: (error as NodeJS.ErrnoException).code ?? "unknown",
      });
      return [];
    }
    const ids: string[] = [];
    for (const name of names) {
      if (!name.endsWith(SOCKET_SUFFIX)) continue;
      const id = name.slice(0, -SOCKET_SUFFIX.length);
      if (HostSessionId.safeParse(id).success) ids.push(id);
    }
    return ids;
  }

  private scanSoon(): void {
    if (this.stopped || this.scanTimer) return;
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null;
      void this.scan();
    }, SCAN_DEBOUNCE_MS);
    this.scanTimer.unref();
  }

  /**
   * The periodic rescan: connects every socket, then closes the rows of hosts that are gone
   * (a held host whose first connect failed and which then exited would otherwise stay
   * `host_unreachable` until the next wake).
   */
  async rescan(): Promise<void> {
    if (this.stopped) return;
    await this.scan();
    if (this.stopped) return;
    const vanished = await this.closeVanished();
    if (vanished > 0) this.options.log.info("hosts_rescanned", { vanished });
  }

  /** Connects every socket without a link; resolves when every attempt settled. */
  async scan(helloMs?: number): Promise<void> {
    if (this.stopped) return;
    const ids = this.socketIds().filter((id) => !this.options.links.get(id));
    await Promise.all(ids.map((id) => this.connectOne(id, null, helloMs)));
  }

  /**
   * One connect attempt (the one path for the dir watch, the rescan, HL5 and the reconcile).
   * Refusals count towards the stale rule.
   */
  async connectOne(
    sessionId: string,
    hostPid: number | null,
    helloMs?: number,
  ): Promise<ConnectResult> {
    const { links, log } = this.options;
    if (
      this.stopped ||
      links.get(sessionId) ||
      this.inFlight.has(sessionId) ||
      this.options.isLaunching(sessionId)
    ) {
      return "skipped";
    }
    this.inFlight.add(sessionId);
    const started = this.clock.mono();
    try {
      const address = this.socketPath(sessionId);
      // Pipes: no record, no address: nothing to connect to.
      if (address === "") return "absent";
      const link = await links.connect(sessionId, address, hostPid, helloMs);
      if (this.options.known && !this.options.known(sessionId)) {
        link.close();
        this.refusals.delete(sessionId);
        if (this.warned.get(sessionId) !== "session_unknown") {
          this.warned.set(sessionId, "session_unknown");
          log.warn("host_session_unknown", { sessionId });
        }
        return "unknown";
      }
      this.refusals.delete(sessionId);
      this.warned.delete(sessionId);
      this.stopRetry(sessionId);
      log.info("host_relinked", { sessionId, ms: Math.round(this.clock.mono() - started) });
      void this.backfill(sessionId, link.hostPid);
      return "linked";
    } catch (error) {
      if (!(error instanceof LinkError)) {
        log.error("host_connect_failed", {
          sessionId,
          code: error instanceof Error ? error.name : "unknown",
        });
        return "failed";
      }
      if (error.code === "absent") return "absent";
      if (error.code === "refused") return this.refused(sessionId);
      this.refusals.delete(sessionId);
      if (error.code === "error" && error.message === "busy") return "busy";
      if (this.warned.get(sessionId) !== error.code) {
        this.warned.set(sessionId, error.code);
        log.warn("host_connect_failed", { sessionId, code: error.code });
      }
      return "failed";
    } finally {
      this.inFlight.delete(sessionId);
    }
  }

  /**
   * A record of the previous build has no start time: read the host's now and store it, only
   * while the link is still open and the record, the link and the probed pid agree.
   */
  private async backfill(sessionId: string, hostPid: number | null): Promise<void> {
    const { backfillStartTime, links } = this.options;
    if (!backfillStartTime || hostPid === null) return;
    const same = (): boolean => {
      const row = this.options.openHosts().find((host) => host.sessionId === sessionId);
      const link = links.get(sessionId);
      return (
        row !== undefined &&
        (row.startTime ?? null) === null &&
        row.hostPid === hostPid &&
        link !== undefined &&
        link.hostPid === hostPid
      );
    };
    try {
      if (!same()) return;
      const startTime = await (this.options.startTimeOf ?? defaultStartTimeOf)(hostPid);
      if (startTime === null || this.stopped || !same()) return;
      backfillStartTime(sessionId, hostPid, startTime);
    } catch (error) {
      this.options.log.error("host_record_failed", {
        sessionId,
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
  }

  /** What process the pid names now, against the open record's start time. */
  private identity(sessionId: string, hostPid: number): Promise<Identity> {
    const row = this.options.openHosts().find((host) => host.sessionId === sessionId);
    const startTime = row !== undefined && row.hostPid === hostPid ? (row.startTime ?? null) : null;
    return (this.options.identify ?? defaultIdentify)({ pid: hostPid, startTime });
  }

  /**
   * The running hosts' id prefixes as far as this session needs them (null: cannot tell). win32
   * has no `ps` title: the open record's identity decides, and without a record nothing does.
   */
  private async hostsAliveFor(sessionId: string): Promise<Set<string> | null> {
    if (!this.byIdentity) return this.hostProcesses();
    const row = this.options.openHosts().find((host) => host.sessionId === sessionId);
    if (row === undefined) return null;
    const identity = await this.identity(sessionId, row.hostPid);
    if (identity === "unknown") return null;
    return new Set(identity === "same" ? [titlePrefix(sessionId)] : []);
  }

  /** A refused connect: the second one in a row with no host process makes the file stale. */
  private async refused(sessionId: string): Promise<ConnectResult> {
    const now = this.clock.wall();
    const gap = this.timing("refusedGapMs", HOST_REFUSED_GAP_MS);
    const previous = this.refusals.get(sessionId);
    if (previous === undefined) {
      this.refusals.set(sessionId, { count: 1, at: now });
      // Try again once the gap passed, so a stale file goes without waiting for the rescan.
      this.retryRefused(sessionId, gap);
      return "refused";
    }
    // Too early to count (timers may fire a little before the wall clock says): try again
    // once the gap has passed.
    if (now - previous.at < gap) {
      this.retryRefused(sessionId, previous.at + gap - now);
      return "refused";
    }
    this.refusals.set(sessionId, { count: previous.count + 1, at: now });
    const processes = await this.hostsAliveFor(sessionId);
    if (this.stopped) return "refused";
    // A launch or continue (same session id) may have started during the `ps` await: its host
    // replaces the stale file and listens at this path, so neither unlink it nor end the session.
    if (this.options.isLaunching(sessionId) || this.options.links.get(sessionId) !== undefined) {
      this.refusals.delete(sessionId);
      return "refused";
    }
    if (processes === null || processes.has(titlePrefix(sessionId))) {
      this.options.log.info("host_socket_kept", {
        sessionId,
        refusals: previous.count + 1,
        why: processes === null ? "ps_failed" : "process_alive",
      });
      return "refused";
    }
    try {
      // A socket file only: a pipe has no file, and the record ends below.
      this.ipc.removeStale(this.socketPath(sessionId));
    } catch (error) {
      this.options.log.warn("host_socket_unlink_failed", {
        sessionId,
        code: (error as NodeJS.ErrnoException).code ?? "unknown",
      });
    }
    this.refusals.delete(sessionId);
    this.options.log.info("host_socket_stale", { sessionId });
    this.ended(sessionId, "stale_socket");
    return "stale";
  }

  /** One more connect after `ms` (plus slack), so a stale file goes without the rescan. */
  private retryRefused(sessionId: string, ms: number): void {
    setTimeout(() => void this.connectOne(sessionId, null), ms + REFUSED_RETRY_SLACK_MS).unref();
  }

  /** HL4 for the session and its host record ended with `reason`. */
  private ended(sessionId: string, reason: ExitReasonOfRow): void {
    this.stopRetry(sessionId);
    const at = stampOf(this.clock);
    try {
      this.options.onSignal({
        kind: "host",
        sessionId,
        frame: { t: "link_lost", hostAlive: false },
        at,
      });
    } catch (error) {
      this.options.log.error("host_signal_failed", {
        sessionId,
        name: error instanceof Error ? error.name : "unknown",
      });
    }
    try {
      this.options.endHost(sessionId, reason, at.wall);
    } catch (error) {
      this.options.log.error("host_record_failed", {
        sessionId,
        code: String((error as { code?: unknown }).code ?? "unknown"),
      });
    }
  }

  // --- HL5 ----------------------------------------------------------------------------------

  /** Retries every `retryMs` while the host process lives; ends the session when it is gone. */
  private startRetry(sessionId: string, hostPid: number): void {
    if (this.stopped || this.retries.has(sessionId)) return;
    const retryMs = this.timing("retryMs", HOST_RETRY_MS);
    let ticks = 0;
    const tick = async () => {
      if (this.stopped || !this.retries.has(sessionId)) return;
      if (this.options.links.get(sessionId)) {
        this.stopRetry(sessionId);
        return;
      }
      let gone = !this.isAlive(hostPid);
      // The first tick and every 10th ask whose process it is: a reused pid is not our host.
      if (!gone && ticks++ % 10 === 0) {
        const identity = await this.identity(sessionId, hostPid);
        if (this.stopped || !this.retries.has(sessionId)) return;
        gone = identity === "gone" || identity === "other";
      }
      if (gone) {
        this.options.log.info("host_gone_while_unlinked", { sessionId });
        this.ended(sessionId, "link_lost");
        return;
      }
      const result = await this.connectOne(sessionId, hostPid);
      if (result === "linked" || result === "stale" || result === "unknown") {
        this.stopRetry(sessionId);
        return;
      }
      if (this.stopped || !this.retries.has(sessionId)) return;
      this.retries.set(sessionId, schedule());
    };
    const schedule = () => {
      const timer = setTimeout(() => void tick(), retryMs);
      timer.unref();
      return timer;
    };
    this.options.log.info("host_retrying", { sessionId });
    this.retries.set(sessionId, schedule());
  }

  private stopRetry(sessionId: string): void {
    const timer = this.retries.get(sessionId);
    if (timer !== undefined) clearTimeout(timer);
    this.retries.delete(sessionId);
  }

  /** Whether an HL5 retry runs for the session (tests). */
  retrying(sessionId: string): boolean {
    return this.retries.has(sessionId);
  }

  // --- reconcile step `hosts` ---------------------------------------------------------------

  /**
   * The reconcile step: links every host (re-reads the linked ones on wake), then closes the
   * open rows of hosts that are gone. Sends nothing but `hello`.
   */
  async reconcileHosts(trigger: "start" | "wake", budgetMs: number): Promise<void> {
    if (this.stopped) return;
    const started = this.clock.mono();
    // A floor of `startConnectMs`: earlier steps that used up the budget (a slow poll) must not
    // leave the hosts too little time to answer `hello`.
    const floorMs = this.timing("startConnectMs", HOST_START_CONNECT_MS);
    const deadline = started + Math.max(budgetMs, floorMs);
    const left = () => deadline - this.clock.mono();
    let relinked = 0;
    if (trigger === "wake") {
      const results = await Promise.all(
        this.options.links
          .all()
          // A launch in flight owns its link until its first turn, and a command waiting for
          // its ack would be answered `channel_failed`: never close those links here.
          .filter((link) => !this.options.isLaunching(link.sessionId) && !link.hasPendingCommands)
          .map((link) => this.reread(link.sessionId, link.hostPid, left, floorMs)),
      );
      relinked = results.filter(Boolean).length;
    }
    // Re-reads and scan share the step's deadline (which carries the floor).
    const connectMs = Math.max(1, Math.min(floorMs, left()));
    const scan = this.scan(connectMs);
    await Promise.race([scan, sleep(connectMs)]);
    this.followUpScan();
    const vanished = await this.closeVanished();
    this.options.log.info("hosts_reconciled", {
      trigger,
      linked: this.options.links.size,
      relinked,
      vanished,
      ms: Math.round(this.clock.mono() - started),
    });
  }

  /**
   * One more scan `retryMs` later when a socket is still unlinked after the step (a `hello` that
   * timed out, `busy`, an error): the 10 s rescan starts only once the API is up.
   */
  private followUpScan(): void {
    const unlinked = this.socketIds().filter(
      (id) => !this.options.links.get(id) && !this.options.isLaunching(id),
    );
    if (unlinked.length === 0 || this.stopped) return;
    setTimeout(
      () => {
        if (!this.stopped) void this.scan();
      },
      this.timing("retryMs", HOST_RETRY_MS),
    ).unref();
  }

  /**
   * Wake re-read of one linked host: close the link (no signal) and connect again, retrying
   * `busy` every 100 ms within the budget. A host that cannot be reached again gets HL5 (alive)
   * or HL4 (gone), like a lost link.
   */
  private async reread(
    sessionId: string,
    hostPid: number | null,
    left: () => number,
    floorMs: number,
  ): Promise<boolean> {
    this.options.links.get(sessionId)?.close();
    const busyRetryMs = this.timing("busyRetryMs", HOST_BUSY_RETRY_MS);
    for (;;) {
      const helloMs = Math.max(floorMs, Math.floor(left()));
      const result = await this.connectOne(sessionId, hostPid, helloMs);
      if (this.options.links.get(sessionId)) return true;
      if (result === "stale" || this.stopped) return false;
      // `busy`: the host has not freed its slot yet; `skipped`: another trigger connects now.
      const again = result === "busy" || (result === "skipped" && this.inFlight.has(sessionId));
      if (!again || left() <= busyRetryMs) break;
      await sleep(busyRetryMs);
    }
    // Checked right before the signal: HL1 of a connect that won meanwhile is never undone.
    if (this.options.links.get(sessionId) || this.stopped) return true;
    if (hostPid !== null && this.isAlive(hostPid)) {
      this.options.onSignal({
        kind: "host",
        sessionId,
        frame: { t: "link_lost", hostAlive: true },
        at: stampOf(this.clock),
      });
      this.startRetry(sessionId, hostPid);
    } else {
      this.ended(sessionId, "link_lost");
    }
    return false;
  }

  /**
   * Closes every open host record whose host has no link, no socket or a dead `host_pid`, and
   * no matching process (`vanished`, with HL4). Returns how many rows it closed.
   */
  private async closeVanished(): Promise<number> {
    const candidates = this.options.openHosts().filter((row) => {
      if (this.options.links.get(row.sessionId)) return false;
      if (this.inFlight.has(row.sessionId) || this.options.isLaunching(row.sessionId)) return false;
      // Pipes: `fileExists` is always false, so an unlinked record is always a candidate.
      return !this.ipc.fileExists(this.socketPath(row.sessionId)) || !this.isAlive(row.hostPid);
    });
    if (candidates.length === 0) return 0;
    // win32 has no `ps` title: the start-time identity decides (gone or another process: ended).
    const byIdentity = this.byIdentity;
    const identities = new Map<string, Identity>();
    if (byIdentity) {
      for (const row of candidates) {
        identities.set(row.sessionId, await this.identity(row.sessionId, row.hostPid));
      }
    }
    const processes = byIdentity ? new Set<string>() : await this.hostProcesses();
    if (this.stopped) return 0;
    if (processes === null) {
      this.options.log.warn("hosts_vanished_skipped", { candidates: candidates.length });
      return 0;
    }
    let closed = 0;
    for (const row of candidates) {
      if (byIdentity) {
        const identity = identities.get(row.sessionId);
        if (identity !== "gone" && identity !== "other") continue;
      } else if (processes.has(titlePrefix(row.sessionId))) continue;
      // A link or a launch may have appeared during the awaits above.
      if (this.options.links.get(row.sessionId) || this.options.isLaunching(row.sessionId))
        continue;
      this.options.log.info("host_vanished", { sessionId: row.sessionId });
      this.ended(row.sessionId, "vanished");
      closed += 1;
    }
    return closed;
  }
}
