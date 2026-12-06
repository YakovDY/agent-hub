/**
 * Provider plugins (FB-15): modules the user names by absolute path in `config.json`. Each
 * runs in its own worker thread, so a plugin that loops or throws cannot freeze or kill the
 * core. A plugin only reports; its sessions are stored and published like any other. One that
 * does not start in time, throws or exits is terminated and switched off for good (no restart).
 * Logs carry the provider id, a code and a position only (AD-18).
 */

import { Worker } from "node:worker_threads";
import { type ParsedReport, ProviderId, ProviderReport } from "@agent-hub/contract/provider";
import { z } from "zod";
import type { Logger } from "../log.ts";

const Hello = z.object({ id: ProviderId, name: z.string().min(1).max(64) });
const RESERVED_ID = "claude";
const STOP_GRACE_MS = 1000;
const FLOOD_REPORTS = 1000;
const FLOOD_WINDOW_MS = 10_000;

export interface ProviderPluginsOptions {
  /** Absolute module paths from `config.json`. */
  paths: readonly string[];
  onReport: (provider: string, report: ParsedReport) => void;
  /** The plugin is off (its id is known and was accepted): its sessions go asleep. */
  onOff: (provider: string) => void;
  log: Logger;
  /** Longest time from creation to `started`. */
  startMs?: number;
}

interface Plugin {
  index: number;
  worker: Worker;
  /** The accepted id, after a valid `hello` that no other plugin holds. */
  id: string | null;
  /** A valid `hello` whose id is not decided yet. */
  pendingId: string | null;
  waitedFrom: number;
  createdAt: number;
  startedEarly: boolean;
  /** Raw reports received while the id was pending. */
  held: unknown[];
  windowStart: number;
  windowCount: number;
  started: boolean;
  off: boolean;
  /** An `error` event arrived; the exit handler decides, after messages are drained. */
  errored: boolean;
  invalidLogged: boolean;
  timer: NodeJS.Timeout | null;
  exited: Promise<void>;
}

export class ProviderPlugins {
  private readonly plugins: Plugin[] = [];
  private stopping = false;
  private readonly startMs: number;

  private readonly options: ProviderPluginsOptions;

  constructor(options: ProviderPluginsOptions) {
    this.options = options;
    this.startMs = options.startMs ?? 10_000;
  }

  /** Starts every worker and returns at once. */
  start(): void {
    this.options.paths.forEach((path, index) => {
      this.spawn(path, index);
    });
  }

  /** Asks every worker to stop, terminates what is left after 1 s. No report follows. */
  async stop(): Promise<void> {
    this.stopping = true;
    const live = this.plugins.filter((plugin) => !plugin.off);
    for (const plugin of this.plugins) {
      if (plugin.timer) clearTimeout(plugin.timer);
      plugin.timer = null;
    }
    for (const plugin of live) plugin.worker.postMessage("stop");
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(live.map((plugin) => plugin.exited)),
      new Promise<void>((resolve) => {
        grace = setTimeout(resolve, STOP_GRACE_MS);
      }),
    ]);
    clearTimeout(grace);
    await Promise.all(live.map((plugin) => plugin.worker.terminate()));
  }

  private spawn(path: string, index: number): void {
    const url = new URL(
      import.meta.url.endsWith(".ts") ? "./plugin-worker.ts" : "./plugin-worker.js",
      import.meta.url,
    );
    const worker = new Worker(url, {
      workerData: { path },
      stdout: true,
      stderr: true,
    });
    // Plugin output never reaches the core's logs.
    worker.stdout.resume();
    worker.stderr.resume();
    const plugin: Plugin = {
      index,
      worker,
      id: null,
      pendingId: null,
      waitedFrom: 0,
      createdAt: Date.now(),
      startedEarly: false,
      held: [],
      windowStart: Date.now(),
      windowCount: 0,
      started: false,
      off: false,
      errored: false,
      invalidLogged: false,
      timer: null,
      exited: new Promise<void>((resolve) => worker.once("exit", () => resolve())),
    };
    this.plugins.push(plugin);
    plugin.timer = setTimeout(
      () => this.switchOff(plugin, "start_timeout"),
      this.options.startMs ?? 10_000,
    );
    plugin.timer.unref();
    // Node delivers the uncaught-error notice on the worker's internal port, apart from
    // `parentPort` messages, so under load `error` can arrive before `hello`. Only mark it here;
    // Node drains both ports before `exit`, so the id is known when the decision is made.
    worker.on("error", () => {
      plugin.errored = true;
      if (plugin.timer) clearTimeout(plugin.timer);
      plugin.timer = null;
    });
    worker.on("exit", () => this.switchOff(plugin, plugin.errored ? "error" : "exit"));
    worker.on("message", (message: unknown) => this.onMessage(plugin, message));
  }

  private onMessage(plugin: Plugin, message: unknown): void {
    if (this.stopping || plugin.off) return;
    if (typeof message !== "object" || message === null) return;
    const { t } = message as { t?: unknown };
    if (t === "hello") {
      if (plugin.id !== null || plugin.pendingId !== null) return;
      const hello = Hello.safeParse(message);
      if (!hello.success) {
        this.switchOff(plugin, "bad_hello");
        return;
      }
      // The id is decided in the order of `providers`, so a duplicate is won by the earlier
      // entry on every boot. The wait does not count against this plugin's start time.
      plugin.pendingId = hello.data.id;
      plugin.waitedFrom = Date.now();
      if (plugin.timer) clearTimeout(plugin.timer);
      plugin.timer = null;
      this.settle();
    } else if (t === "started") {
      if (plugin.pendingId === null && plugin.id === null) return;
      if (plugin.id === null) {
        plugin.startedEarly = true;
        return;
      }
      this.markStarted(plugin);
    } else if (t === "report") {
      if (!this.countReport(plugin)) return;
      if (plugin.pendingId === null && plugin.id === null) return;
      if (plugin.id === null) {
        plugin.held.push((message as { report?: unknown }).report);
        return;
      }
      this.accept(plugin, (message as { report?: unknown }).report);
    }
  }

  /** At most `FLOOD_REPORTS` reports per `FLOOD_WINDOW_MS`; false after the plugin was cut off. */
  private countReport(plugin: Plugin): boolean {
    const now = Date.now();
    if (now - plugin.windowStart > FLOOD_WINDOW_MS) {
      plugin.windowStart = now;
      plugin.windowCount = 0;
    }
    plugin.windowCount += 1;
    if (plugin.windowCount > FLOOD_REPORTS) {
      this.switchOff(plugin, "flood");
      return false;
    }
    return true;
  }

  private accept(plugin: Plugin, raw: unknown): void {
    if (plugin.id === null) return;
    const parsed = ProviderReport.safeParse(raw);
    if (!parsed.success) {
      if (!plugin.invalidLogged) {
        plugin.invalidLogged = true;
        this.options.log.warn("provider_report_invalid", { provider: plugin.id });
      }
      return;
    }
    this.options.onReport(plugin.id, parsed.data);
  }

  private markStarted(plugin: Plugin): void {
    plugin.started = true;
    if (plugin.timer) clearTimeout(plugin.timer);
    plugin.timer = null;
  }

  /**
   * Decides pending ids in config order: a plugin waits until every earlier entry has said
   * hello (accepted or off) or is off, then takes its id or is switched off as `id_taken`.
   */
  private settle(): void {
    for (const plugin of this.plugins) {
      if (plugin.off || plugin.id !== null) continue;
      const id = plugin.pendingId;
      if (id === null) return; // no hello yet: every later entry waits for it
      const taken =
        id === RESERVED_ID ||
        this.plugins.some((other) => other !== plugin && !other.off && other.id === id);
      if (taken) {
        this.switchOff(plugin, "id_taken", id);
        continue;
      }
      plugin.id = id;
      const held = plugin.held;
      plugin.held = [];
      for (const raw of held) {
        if (plugin.off || this.stopping) return;
        this.accept(plugin, raw);
      }
      if (plugin.startedEarly) {
        this.markStarted(plugin);
      } else {
        // The rest of the start budget, counted from the hello.
        const left = Math.max(1, this.startMs - (plugin.waitedFrom - plugin.createdAt));
        plugin.timer = setTimeout(() => this.switchOff(plugin, "start_timeout"), left);
        plugin.timer.unref();
      }
    }
  }

  /** Stops applying reports (shutdown has begun); `stop()` still ends the workers. */
  mute(): void {
    this.stopping = true;
  }

  /** Terminates the worker, puts its sessions asleep and logs one line; once per plugin. */
  private switchOff(plugin: Plugin, reason: string, claimedId?: string): void {
    if (this.stopping || plugin.off) return;
    plugin.off = true;
    if (plugin.timer) clearTimeout(plugin.timer);
    plugin.timer = null;
    void plugin.worker.terminate();
    const provider = plugin.id ?? claimedId ?? plugin.pendingId;
    this.options.log.warn("provider_off", { index: plugin.index, provider, reason });
    if (plugin.id !== null) this.options.onOff(plugin.id);
    this.settle();
  }
}
