/**
 * The stream-json harness (AD-36): it hosts `claude -p` sessions the way the IDE plugin does,
 * with the working directory under `<repo>/sandbox/e2e/` only and its own `--settings` file
 * (never `~/.claude/settings.json`). Session output stays in memory; nothing is written to disk.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertUnderE2e, claudeBin, E2E_ROOT } from "./support/paths.ts";

/** Writes the harness settings file (empty until story 1.5 points hooks at a dev home). */
export function writeHarnessSettings(settings: Record<string, unknown> = {}): string {
  const dir = join(E2E_ROOT, ".harness");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "settings.json");
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  return path;
}

export interface HarnessOptions {
  /** Must be under `<repo>/sandbox/e2e/`. */
  cwd: string;
  settingsPath: string;
  sessionId?: string;
  claudeBin?: string;
}

export class HarnessSession {
  readonly sessionId: string;
  /** realpath of the session's working directory. */
  readonly cwd: string;
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
  /** stream-json stdout lines, in memory only. */
  readonly lines: string[] = [];

  private constructor(sessionId: string, cwd: string, child: ChildProcess) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.child = child;
    this.exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
    let partial = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const parts = (partial + chunk).split("\n");
      partial = parts.pop() ?? "";
      for (const line of parts) if (line.length > 0) this.lines.push(line);
    });
    child.stderr?.resume();
  }

  /**
   * Starts an idle session: `claude -p` in stream-json mode with stdin kept open. No message
   * is sent, so no model turn runs until `send` is called.
   */
  static start(options: HarnessOptions): HarnessSession {
    const cwd = assertUnderE2e(options.cwd);
    const sessionId = options.sessionId ?? randomUUID();
    const child = spawn(
      options.claudeBin ?? claudeBin(),
      [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-prompt-tool",
        "stdio",
        "--permission-mode",
        "default",
        "--session-id",
        sessionId,
        "--settings",
        options.settingsPath,
      ],
      { cwd, stdio: ["pipe", "pipe", "pipe"], env: process.env },
    );
    return new HarnessSession(sessionId, cwd, child);
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get running(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  /** Sends one stream-json user message (a model turn). */
  send(text: string): void {
    this.child.stdin?.write(
      `${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`,
    );
  }

  /** Closes stdin and waits for the exit; escalates to SIGTERM, then SIGKILL. */
  async close(ms = 5000): Promise<number | null> {
    if (!this.running) return this.child.exitCode;
    this.child.stdin?.end();
    if (await settlesWithin(this.exited, ms)) return this.exited;
    this.child.kill("SIGTERM");
    if (await settlesWithin(this.exited, 2000)) return this.exited;
    this.kill();
    return this.exited;
  }

  kill(): void {
    if (this.running) this.child.kill("SIGKILL");
  }
}

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
