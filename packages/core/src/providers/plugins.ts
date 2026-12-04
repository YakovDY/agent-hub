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
  started: boolean;
  off: boolean;
  invalidLogged: boolean;
  timer: NodeJS.Timeout | null;
  exited: Promise<void>;
}

export class ProviderPlugins {
  private readonly plugins: Plugin[] = [];
  private stopping = false;

  private readonly options: ProviderPluginsOptions;

  constructor(options: ProviderPluginsOptions) {
    this.options = options;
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
      started: false,
      off: false,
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
    worker.on("error", () => this.switchOff(plugin, "error"));
    worker.on("exit", () => this.switchOff(plugin, "exit"));
    worker.on("message", (message: unknown) => this.onMessage(plugin, message));
  }

  private onMessage(plugin: Plugin, message: unknown): void {
    if (this.stopping || plugin.off) return;
    if (typeof message !== "object" || message === null) return;
    const { t } = message as { t?: unknown };
    if (t === "hello") {
      if (plugin.id !== null) return;
      const hello = Hello.safeParse(message);
      if (!hello.success) {
        this.switchOff(plugin, "bad_hello");
        return;
      }
      const id = hello.data.id;
      const taken =
        id === RESERVED_ID || this.plugins.some((other) => other !== plugin && other.id === id);
      if (taken) {
        this.switchOff(plugin, "id_taken", id);
        return;
      }
      plugin.id = id;
    } else if (t === "started") {
      if (plugin.id === null) return;
      plugin.started = true;
      if (plugin.timer) clearTimeout(plugin.timer);
      plugin.timer = null;
    } else if (t === "report") {
      if (plugin.id === null) return;
      const parsed = ProviderReport.safeParse((message as { report?: unknown }).report);
      if (!parsed.success) {
        if (!plugin.invalidLogged) {
          plugin.invalidLogged = true;
          this.options.log.warn("provider_report_invalid", { provider: plugin.id });
        }
        return;
      }
      this.options.onReport(plugin.id, parsed.data);
    }
  }

  /** Terminates the worker, puts its sessions asleep and logs one line; once per plugin. */
  private switchOff(plugin: Plugin, reason: string, claimedId?: string): void {
    if (this.stopping || plugin.off) return;
    plugin.off = true;
    if (plugin.timer) clearTimeout(plugin.timer);
    plugin.timer = null;
    void plugin.worker.terminate();
    const provider = plugin.id ?? claimedId ?? null;
    this.options.log.warn("provider_off", { index: plugin.index, provider, reason });
    if (plugin.id !== null) this.options.onOff(plugin.id);
  }
}
