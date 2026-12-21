/**
 * FB-97: runs a folder listing in a short-lived child process (`folders-run.ts`), because a file
 * call that hangs keeps a libuv thread of its process for good, and four of them would block all
 * async file work of the core. At most `maxChildren` run at once; another request waits for a slot
 * within the same limit. The child is killed (SIGKILL) as soon as its result is complete or the
 * limit passes, without waiting for it to exit. Its environment holds only a larger thread pool
 * (and `SystemRoot` on Windows, which Node needs); its arguments hold no path.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ErrorCodes } from "@agent-hub/contract";
import { realPathOf } from "@agent-hub/platform/layout";
import { FOLDERS_LIST_MS, type FolderResult } from "./folders.ts";
import type { FolderRunRequest } from "./folders-run.ts";

export const FOLDERS_MAX_CHILDREN = 2;

const FAILED: FolderResult = { ok: false, code: ErrorCodes.pathNotReadable };

export interface FolderRunnerOptions {
  /** The child's entry file (tests use a stub). */
  entry?: URL;
  limitMs?: number;
  maxChildren?: number;
}

export class FolderRunner {
  private readonly children = new Set<ChildProcess>();
  private readonly waiters: (() => void)[] = [];
  private stopped = false;
  private readonly entry: URL;
  private readonly limitMs: number;
  private readonly maxChildren: number;

  constructor(options: FolderRunnerOptions = {}) {
    this.entry =
      options.entry ??
      new URL(
        import.meta.url.endsWith(".ts") ? "./folders-run.ts" : "./folders-run.js",
        import.meta.url,
      );
    this.limitMs = options.limitMs ?? FOLDERS_LIST_MS;
    this.maxChildren = options.maxChildren ?? FOLDERS_MAX_CHILDREN;
  }

  /** Children running now. */
  get running(): number {
    return this.children.size;
  }

  /** Kills every child and refuses new work (core shutdown). */
  stop(): void {
    this.stopped = true;
    for (const child of this.children) child.kill("SIGKILL");
    this.children.clear();
    for (const wake of this.waiters.splice(0)) wake();
  }

  async list(request: FolderRunRequest): Promise<FolderResult> {
    const deadline = Date.now() + this.limitMs;
    if (!(await this.slot(deadline))) return FAILED;
    return this.run(request, Math.max(0, deadline - Date.now()));
  }

  /** True when a slot was taken before `deadline`. */
  private async slot(deadline: number): Promise<boolean> {
    while (!this.stopped && Date.now() < deadline) {
      if (this.children.size < this.maxChildren) return true;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, Math.max(0, deadline - Date.now()));
        timer.unref();
        const waiters = this.waiters;
        function done(): void {
          clearTimeout(timer);
          const at = waiters.indexOf(done);
          if (at >= 0) waiters.splice(at, 1);
          resolve();
        }
        waiters.push(done);
      });
    }
    return false;
  }

  private run(request: FolderRunRequest, ms: number): Promise<FolderResult> {
    const args = import.meta.url.endsWith(".ts")
      ? ["--conditions=development", fileURLToPath(this.entry)]
      : [fileURLToPath(this.entry)];
    const env: NodeJS.ProcessEnv = { UV_THREADPOOL_SIZE: "32" };
    if (process.platform === "win32" && process.env.SystemRoot) {
      env.SystemRoot = process.env.SystemRoot;
    }
    let child: ChildProcess;
    try {
      child = spawn(realPathOf(process.execPath), args, {
        env,
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch {
      return Promise.resolve(FAILED);
    }
    this.children.add(child);
    return new Promise<FolderResult>((resolve) => {
      let out = "";
      let settled = false;
      const finish = (result: FolderResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill("SIGKILL");
        this.children.delete(child);
        const wake = this.waiters.shift();
        wake?.();
        resolve(result);
      };
      const timer = setTimeout(() => finish(FAILED), ms);
      timer.unref();
      child.on("error", () => finish(FAILED));
      child.on("close", () => finish(FAILED));
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(JSON.stringify(request));
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        out += chunk;
        if (!out.endsWith("\n")) return;
        try {
          finish(JSON.parse(out) as FolderResult);
        } catch {
          finish(FAILED);
        }
      });
    });
  }
}

let shared: FolderRunner | null = null;

/** The core's one runner. */
export function folderRunner(): FolderRunner {
  shared ??= new FolderRunner();
  return shared;
}

/** Core shutdown: kills the children that are still listing. */
export function stopFolderRunner(): void {
  shared?.stop();
  shared = null;
}
