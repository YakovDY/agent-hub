/** A dev core for e2e runs: sources, a temp `AGENT_HUB_HOME`, offset ports (never 47800/1). */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORE_MAIN, E2E_ROOT } from "./paths.ts";

const BASE_API = 47800;
const BASE_HOOK = 47801;

export interface DevCore {
  home: string;
  /** `AGENT_HUB_PORT_OFFSET` of this core. */
  offset: number;
  apiPort: number;
  baseUrl: string;
  adminSock: string;
  child: ChildProcess;
  stderr(): string;
  /** The JSON log lines the dev core mirrored to stderr so far, parsed. */
  logs(): Array<Record<string, unknown>>;
  stop(): Promise<number | null>;
  /** SIGKILL, as a crash: no clean shutdown, the lock and socket files stay behind. */
  kill(): Promise<number | null>;
  /** Stops the core if running and removes the temp home. */
  dispose(): Promise<void>;
}

function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1" }, () => server.close(() => resolve(true)));
  });
}

async function freeOffset(): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const offset = 200 + Math.floor(Math.random() * 5000) * 2;
    if ((await canBind(BASE_API + offset)) && (await canBind(BASE_HOOK + offset))) return offset;
  }
  throw new Error("no free port pair");
}

export interface DevCoreOptions {
  /** Extra environment (e.g. `AGENT_HUB_HOOK_RECORD_DIR` for record mode). */
  env?: Record<string, string>;
  /** Reuse this home (a restart after `kill`); default: a new temp home. */
  home?: string;
  /** Port offset (e.g. from `AGENT_HUB_PORT_OFFSET` 1900–1999); default: a free random one. */
  offset?: number;
}

export async function startDevCore(
  config: Record<string, unknown> = {},
  options: DevCoreOptions = {},
): Promise<DevCore> {
  // Short path: a macOS Unix socket path is at most 103 bytes.
  const home = options.home ?? mkdtempSync(join(tmpdir(), "ah-e2e-"));
  writeFileSync(join(home, "config.json"), JSON.stringify(config));
  const offset = options.offset ?? (await freeOffset());
  const apiPort = BASE_API + offset;
  // The core's cwd (so its `claude agents --json` runs there); missing on a fresh checkout.
  mkdirSync(E2E_ROOT, { recursive: true });
  const child = spawn(process.execPath, ["--conditions=development", CORE_MAIN], {
    cwd: E2E_ROOT,
    env: {
      ...process.env,
      AGENT_HUB_HOME: home,
      AGENT_HUB_PORT_OFFSET: String(offset),
      AGENT_HUB_DEV: "1",
      ...options.env,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const exited = new Promise<number | null>((resolve) => child.once("exit", (c) => resolve(c)));
  const baseUrl = `http://127.0.0.1:${apiPort}`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`dev core exited ${child.exitCode}`);
    try {
      if ((await fetch(`${baseUrl}/api/meta`)).ok) break;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error("dev core did not answer /api/meta in 10 s");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    return exited;
  };
  return {
    home,
    offset,
    apiPort,
    baseUrl,
    adminSock: join(home, "admin.sock"),
    child,
    stderr: () => stderr,
    logs: () =>
      stderr.split("\n").flatMap((line) => {
        if (!line.startsWith("{")) return [];
        try {
          return [JSON.parse(line) as Record<string, unknown>];
        } catch {
          return [];
        }
      }),
    stop,
    async kill() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
      return child.exitCode;
    },
    async dispose() {
      await stop();
      rmSync(home, { recursive: true, force: true });
    },
  };
}
