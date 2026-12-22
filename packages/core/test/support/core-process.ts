/** Spawns a real agent-hub-core from sources on a temp home and offset ports (tests only). */

import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Meta } from "@agent-hub/contract";
import { ipc } from "@agent-hub/platform/ipc";
import { SANDBOX } from "./sandbox.ts";

export const CORE_MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
export const BASE_API = 47800;
export const BASE_HOOK = 47801;

export interface CoreProcess {
  child: ChildProcess;
  /** The core's `AGENT_HUB_HOME`. */
  home: string;
  exit: Promise<number | null>;
  stderr: () => string;
}

export interface StartCoreOptions {
  /** `AGENT_HUB_DEV=1` (debug routes, logs mirrored to stderr); default off. */
  dev?: boolean;
  /** Extra environment for the core (e.g. variables of a parent Claude Code session). */
  env?: Record<string, string>;
}

/**
 * A Claude Code profile of the test's own that trusts `sandbox/` (FB-95). Without it a launch would
 * read the trust and the transcripts of whoever runs the tests, and pass on that Mac only.
 */
function testProfile(home: string): string {
  const dir = join(home, "claude-profile");
  mkdirSync(dir, { recursive: true });
  const projects = { [SANDBOX.replace(/[\\/]+$/, "")]: { hasTrustDialogAccepted: true } };
  writeFileSync(join(dir, ".claude.json"), JSON.stringify({ projects }));
  return dir;
}

export function startCore(
  home: string,
  offset: number,
  options: StartCoreOptions = {},
): CoreProcess {
  const child = spawn(process.execPath, ["--conditions=development", CORE_MAIN], {
    env: {
      ...process.env,
      AGENT_HUB_HOME: home,
      AGENT_HUB_PORT_OFFSET: String(offset),
      AGENT_HUB_DEV: options.dev ? "1" : "",
      CLAUDE_CONFIG_DIR: testProfile(home),
      ...options.env,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const exit = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, home, exit, stderr: () => stderr };
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The epoch in `<home>/core.lock`, or null when it cannot be read. */
function lockEpoch(home: string): string | null {
  try {
    const lock = JSON.parse(readFileSync(join(home, "core.lock"), "utf8")) as { epoch?: unknown };
    return typeof lock.epoch === "string" ? lock.epoch : null;
  } catch {
    return null;
  }
}

export async function waitForMeta(apiPort: number, core: CoreProcess, ms = 20_000): Promise<Meta> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (core.child.exitCode !== null) {
      throw new Error(`core exited ${core.child.exitCode}: ${core.stderr()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${apiPort}/api/meta`);
      if (response.ok) {
        const meta = Meta.parse(await response.json());
        // Only this core's answer counts: under parallel test files another core may hold the
        // port (this one then exits 75 or 1), so the epoch must match this home's lock file.
        if (lockEpoch(core.home) === meta.epoch) return meta;
      }
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`no /api/meta on ${apiPort} within ${ms} ms`);
}

export async function stopCore(core: CoreProcess, signal: NodeJS.Signals = "SIGTERM") {
  core.child.kill(signal);
  return withTimeout(core.exit, 15_000, `core exit after ${signal}`);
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

/** A random non-zero offset whose API and hook ports are both free (OS-assigned). */
export function freeOffset(): Promise<number> {
  return osFreeOffset();
}

/** One HTTP request over the admin socket, with an optional JSON body. */
export function adminRequest(
  socketPath: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> =
      body === undefined ? {} : { "content-type": "application/json" };
    const request = httpRequest(
      { ...ipc.httpOptions(socketPath), method, path, headers },
      (response) => {
        let text = "";
        response.on("data", (chunk) => {
          text += String(chunk);
        });
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) }),
        );
      },
    );
    request.on("error", reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

/**
 * Holds a killed core's two ports until its restart, so a parallel test file (or another
 * worktree) picking offsets from the same range cannot take them meanwhile. Returns the release.
 */
export async function holdPorts(offset: number): Promise<() => Promise<void>> {
  const servers: Server[] = [];
  for (const port of [BASE_API + offset, BASE_HOOK + offset]) {
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve());
    });
    servers.push(server);
  }
  return async () => {
    await Promise.all(
      servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  };
}
