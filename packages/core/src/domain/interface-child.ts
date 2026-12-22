/**
 * FB-106: reads the folder of one's own interface through a child process (`interface-run.ts`).
 * A file call on a dead network disk, or one that waits for a macOS permission question, never
 * returns: in the core it would stop everything (synchronous) or hold one of the four libuv
 * threads for good. The child starts with the first question and stays; when it says nothing for
 * `limitMs` it is killed, and for `pauseMs` every question is answered at once with "does not
 * answer". A killed child may outlive the signal while its call hangs, so at most two do.
 */
import { type ChildProcess, fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { InterfaceGuards } from "@agent-hub/platform/interface-folder";
import { realPathOf } from "@agent-hub/platform/layout";

/** A file as it was opened; `version` changes with its content. */
export interface OwnFile {
  /** Path inside the folder, `/` between the parts. */
  name: string;
  size: number;
  version: string;
}

export type InterfaceQuestion =
  | { op: "check" }
  | { op: "open"; segments: readonly string[] }
  | { op: "read"; segments: readonly string[]; version: string; offset: number; length: number };

/** `problem`: why the folder cannot be used. `file` and `data` are null when there is none. */
export interface InterfaceAnswer {
  problem?: string;
  file?: OwnFile | null;
  data?: Uint8Array | null;
}

/** What `/own/` needs: one question, one answer; it never throws and never waits for long. */
export interface OwnInterface {
  ask(question: InterfaceQuestion): Promise<InterfaceAnswer>;
}

const SILENT: InterfaceAnswer = { problem: "the folder does not answer" };
const MAX_STUCK = 2;

export interface InterfaceReaderOptions {
  /** The child's entry file (tests use a stub). */
  entry?: URL;
  /** The longest silence of a running child while a question waits. */
  limitMs?: number;
  /** The longest start of the child. */
  startMs?: number;
  pauseMs?: number;
}

export class InterfaceReader implements OwnInterface {
  private child: ChildProcess | null = null;
  private ready = false;
  private readonly stuck = new Set<ChildProcess>();
  private readonly pending = new Map<number, (answer: InterfaceAnswer) => void>();
  private timer: NodeJS.Timeout | null = null;
  private nextId = 1;
  private pausedUntil = 0;
  private stopped = false;
  private readonly dir: string;
  private readonly guards: InterfaceGuards;
  private readonly entry: URL;
  private readonly limitMs: number;
  private readonly startMs: number;
  private readonly pauseMs: number;

  constructor(dir: string, guards: InterfaceGuards, options: InterfaceReaderOptions = {}) {
    this.dir = dir;
    this.guards = guards;
    this.entry =
      options.entry ??
      new URL(
        import.meta.url.endsWith(".ts") ? "./interface-run.ts" : "./interface-run.js",
        import.meta.url,
      );
    this.limitMs = options.limitMs ?? 3_000;
    this.startMs = options.startMs ?? 10_000;
    this.pauseMs = options.pauseMs ?? 10_000;
  }

  ask(question: InterfaceQuestion): Promise<InterfaceAnswer> {
    if (this.stopped || performance.now() < this.pausedUntil) return Promise.resolve(SILENT);
    const child = this.child ?? this.start();
    if (child === null) return Promise.resolve(SILENT);
    return new Promise((resolve) => {
      const id = this.nextId++;
      this.pending.set(id, resolve);
      if (this.timer === null) this.arm();
      child.send({ id, ...question }, (error) => {
        if (error) this.drop(child);
      });
    });
  }

  /** Kills the child and refuses new work (core shutdown). */
  stop(): void {
    this.stopped = true;
    if (this.child) this.drop(this.child);
  }

  private start(): ChildProcess | null {
    if (this.stuck.size >= MAX_STUCK) return null;
    const env: NodeJS.ProcessEnv = {};
    if (process.platform === "win32" && process.env.SystemRoot) {
      env.SystemRoot = process.env.SystemRoot;
    }
    let child: ChildProcess;
    try {
      child = fork(fileURLToPath(this.entry), [], {
        execPath: realPathOf(process.execPath),
        execArgv: import.meta.url.endsWith(".ts") ? ["--conditions=development"] : [],
        env,
        serialization: "advanced",
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        windowsHide: true,
      });
    } catch {
      this.pausedUntil = performance.now() + this.pauseMs;
      return null;
    }
    this.child = child;
    this.ready = false;
    child.on("error", () => this.drop(child));
    child.on("exit", () => {
      this.stuck.delete(child);
      this.drop(child);
    });
    child.on("message", (message) => {
      if (this.child !== child) return;
      this.ready = true;
      const { id, ...answer } = message as InterfaceAnswer & { id?: number };
      if (id !== undefined) {
        this.pending.get(id)?.(answer);
        this.pending.delete(id);
      }
      this.arm();
    });
    child.send({ dir: this.dir, guards: this.guards }, () => undefined);
    // Neither the child nor its channel keeps the core alive.
    child.unref();
    child.channel?.unref();
    return child;
  }

  /** Waits for the child's next word while a question is open. */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const { child } = this;
    if (child === null || this.pending.size === 0) return;
    this.timer = setTimeout(() => this.drop(child), this.ready ? this.limitMs : this.startMs);
    this.timer.unref();
  }

  private drop(child: ChildProcess): void {
    if (this.child !== child) return;
    this.child = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pausedUntil = performance.now() + this.pauseMs;
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      this.stuck.add(child);
      child.kill("SIGKILL");
    }
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const resolve of waiting) resolve(SILENT);
  }
}
