/** Spawns a real agent-hub-core from sources on a temp home and offset ports (tests only). */
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Meta } from "@agent-hub/contract";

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

export async function waitForMeta(apiPort: number, core: CoreProcess, ms = 5000): Promise<Meta> {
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
  return withTimeout(core.exit, 5000, `core exit after ${signal}`);
}

function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1" }, () => server.close(() => resolve(true)));
  });
}

/**
 * Offsets from `AGENT_HUB_TEST_PORT_OFFSETS="<min>-<max>"` (even values in the range), or null
 * when unset. Lets parallel test runs keep to disjoint port ranges.
 */
export function offsetRange(value = process.env.AGENT_HUB_TEST_PORT_OFFSETS): number[] | null {
  if (value === undefined || value === "") return null;
  const match = /^(\d+)-(\d+)$/.exec(value.trim());
  if (!match) throw new Error("AGENT_HUB_TEST_PORT_OFFSETS must look like 1800-1899");
  const min = Number(match[1]);
  const max = Number(match[2]);
  const offsets: number[] = [];
  for (let offset = min + (min % 2); offset <= max; offset += 2) offsets.push(offset);
  if (offsets.length === 0 || max + BASE_HOOK > 65535) {
    throw new Error("AGENT_HUB_TEST_PORT_OFFSETS holds no usable even offset");
  }
  return offsets;
}

/**
 * A random non-zero offset whose API and hook ports are both free (within
 * `AGENT_HUB_TEST_PORT_OFFSETS` when set).
 */
export async function freeOffset(): Promise<number> {
  const all = offsetRange();
  // The top fifth of the range belongs to the installer tests (`freeInstallOffset`).
  const range =
    all && all.length >= 10 ? all.slice(0, all.length - Math.ceil(all.length / 5)) : all;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const offset = range
      ? (range[Math.floor(Math.random() * range.length)] as number)
      : 1000 + Math.floor(Math.random() * 5000) * 2;
    if (offset === 0) continue;
    if ((await canBind(BASE_API + offset)) && (await canBind(BASE_HOOK + offset))) return offset;
  }
  throw new Error("no free port pair");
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
    const request = httpRequest({ socketPath, method, path, headers }, (response) => {
      let text = "";
      response.on("data", (chunk) => {
        text += String(chunk);
      });
      response.on("end", () =>
        resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) }),
      );
    });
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
