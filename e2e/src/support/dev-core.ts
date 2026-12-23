/** A dev core for e2e runs: sources, a temp `AGENT_HUB_HOME`, offset ports (never 47800/1). */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORE_MAIN, cleanClaudeEnv, E2E_ROOT } from "./paths.ts";

const BASE_API = 47800;
const BASE_HOOK = 47801;

export interface DevCore {
  home: string;
  /** `AGENT_HUB_PORT_OFFSET` of this core (a restart with `reuse` keeps it). */
  offset: number;
  apiPort: number;
  baseUrl: string;
  adminSock: string;
  child: ChildProcess;
  /** `Date.now()` when `/api/meta` first answered. */
  upAt: number;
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

/**
 * A port offset whose API and hook ports are both free and claimed by this process. Test
 * processes (parallel files, other worktrees) share one claim directory in the OS temp dir: a
 * port is taken by creating `<port>.claim` exclusively (holding the owner's pid; a dead owner's
 * claim is stale), so two runs never pick the same port, whatever the timing. Offsets 2-1349
 * keep both ports in 47802-49150, below the OS's ephemeral range (client sockets and `:0`
 * listeners never land there) and never 0 (47800/47801). Claims are released at process exit.
 */
const CLAIM_DIR = join(tmpdir(), "agent-hub-test-ports");
const claimed = new Set<string>();

function claimFile(port: number): string {
  return join(CLAIM_DIR, `${port}.claim`);
}

function claimPort(port: number): boolean {
  const file = claimFile(port);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" });
      claimed.add(file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
      let owner = 0;
      try {
        owner = Number(readFileSync(file, "utf8"));
      } catch {
        continue; // gone meanwhile: retry the claim
      }
      let alive = owner > 0;
      if (alive) {
        try {
          process.kill(owner, 0);
        } catch (killError) {
          alive = (killError as NodeJS.ErrnoException).code === "EPERM";
        }
      }
      if (alive) return false;
      rmSync(file, { force: true });
    }
  }
  return false;
}

function releaseClaims(): void {
  for (const file of claimed) rmSync(file, { force: true });
  claimed.clear();
}

async function osFreeOffset(): Promise<number> {
  mkdirSync(CLAIM_DIR, { recursive: true });
  if (claimed.size === 0) process.once("exit", releaseClaims);
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const offset = 2 + Math.floor(Math.random() * 1348);
    const api = BASE_API + offset;
    const hook = BASE_HOOK + offset;
    if (!claimPort(api)) continue;
    if (!claimPort(hook)) {
      rmSync(claimFile(api), { force: true });
      claimed.delete(claimFile(api));
      continue;
    }
    if ((await canBind(api)) && (await canBind(hook))) return offset;
    // Held by an unrelated program: the claims stay (never retried by this run).
  }
  throw new Error("no free port pair");
}

/** A free offset (OS-assigned ports); never 0 (47800/47801). */
function freeOffset(): Promise<number> {
  return osFreeOffset();
}

export interface DevCoreOptions {
  /** Extra environment (e.g. `AGENT_HUB_HOOK_RECORD_DIR` for record mode). */
  env?: Record<string, string>;
  /** Reuse this home (a restart after `kill`); default: a new temp home. */
  home?: string;
  /** Port offset (e.g. from `AGENT_HUB_PORT_OFFSET` 1900–1999); default: a free random one. */
  offset?: number;
  /**
   * Restart on the home and ports of a core that was stopped or killed (its `config.json` is
   * kept; `config` is ignored then).
   */
  reuse?: { home: string; offset: number };
  /**
   * The unpacked folder of a released bundle (`bundle.json`, `node/`, `node_modules/`): that
   * release's core runs with its own Node, not the sources. For tests against old hubs.
   */
  bundle?: string;
}

export async function startDevCore(
  config: Record<string, unknown> = {},
  options: DevCoreOptions = {},
): Promise<DevCore> {
  let home: string;
  let offset: number;
  if (options.reuse) {
    ({ home, offset } = options.reuse);
  } else {
    // Short path: a macOS Unix socket path is at most 103 bytes.
    home = options.home ?? mkdtempSync(join(tmpdir(), "ah-e2e-"));
    // Never the real Swttch registry: a missing dir in the temp home unless a test sets one.
    const swttch = (config.swttch ?? {}) as Record<string, unknown>;
    const registryDir =
      typeof swttch.registryDir === "string" && swttch.registryDir !== ""
        ? swttch.registryDir
        : join(home, "no-swttch-registry");
    const effective = { ...config, swttch: { ...swttch, registryDir } };
    writeFileSync(join(home, "config.json"), JSON.stringify(effective));
    offset = options.offset ?? (await freeOffset());
  }
  const apiPort = BASE_API + offset;
  // The core's cwd (so its `claude agents --json` runs there); missing on a fresh checkout.
  mkdirSync(E2E_ROOT, { recursive: true });
  const [node, args] =
    options.bundle === undefined
      ? [process.execPath, ["--conditions=development", CORE_MAIN]]
      : [
          join(options.bundle, "node", "bin", "node"),
          [join(options.bundle, "node_modules", "@agent-hub", "core", "dist", "main.js")],
        ];
  const child = spawn(node, args, {
    cwd: E2E_ROOT,
    env: {
      ...cleanClaudeEnv(),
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
  let upAt: number;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`dev core exited ${child.exitCode}`);
    try {
      if ((await fetch(`${baseUrl}/api/meta`)).ok) {
        upAt = Date.now();
        break;
      }
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) {
      // Left running, a slow core would keep this process alive for ever.
      child.kill("SIGTERM");
      throw new Error("dev core did not answer /api/meta in 10 s");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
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
    upAt,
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
      // A step that failed once in many runs can only be explained from the core's log.
      const logDir = process.env.AGENT_HUB_E2E_LOG_DIR;
      if (logDir) {
        mkdirSync(logDir, { recursive: true });
        writeFileSync(join(logDir, `core-${offset}-${Date.now()}.log`), stderr);
      }
      rmSync(home, { recursive: true, force: true });
    },
  };
}
