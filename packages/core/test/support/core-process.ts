/** Spawns a real agent-hub-core from sources on a temp home and offset ports (tests only). */
import { type ChildProcess, spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { Meta } from "@agent-hub/contract";

export const CORE_MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
export const BASE_API = 47800;
export const BASE_HOOK = 47801;

export interface CoreProcess {
  child: ChildProcess;
  exit: Promise<number | null>;
  stderr: () => string;
}

export function startCore(home: string, offset: number): CoreProcess {
  const child = spawn(process.execPath, ["--conditions=development", CORE_MAIN], {
    env: {
      ...process.env,
      AGENT_HUB_HOME: home,
      AGENT_HUB_PORT_OFFSET: String(offset),
      AGENT_HUB_DEV: "",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const exit = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, exit, stderr: () => stderr };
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

export async function waitForMeta(apiPort: number, core: CoreProcess, ms = 5000): Promise<Meta> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (core.child.exitCode !== null) {
      throw new Error(`core exited ${core.child.exitCode}: ${core.stderr()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${apiPort}/api/meta`);
      if (response.ok) return Meta.parse(await response.json());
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

/** A random non-zero offset whose API and hook ports are both free. */
export async function freeOffset(): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const offset = 1000 + Math.floor(Math.random() * 5000) * 2;
    if ((await canBind(BASE_API + offset)) && (await canBind(BASE_HOOK + offset))) return offset;
  }
  throw new Error("no free port pair");
}

/** One HTTP request over the admin socket. */
export function adminRequest(
  socketPath: string,
  method: "GET" | "POST",
  path: string,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ socketPath, method, path }, (response) => {
      let text = "";
      response.on("data", (chunk) => {
        text += String(chunk);
      });
      response.on("end", () =>
        resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) }),
      );
    });
    request.on("error", reject);
    request.end();
  });
}
