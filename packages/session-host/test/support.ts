/** Runs the session host from source against the fake CLI, on a short temp dir under /tmp. */

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type CoreToHostFrame,
  encodeFrame,
  HOST_PROTOCOL_VERSION,
  type HostSpec,
  LineSplitter,
} from "@agent-hub/contract/host";
import { shortTmpDir } from "../../../test-support/platform.ts";

export const HOST_MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
export const FAKE_CLAUDE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));

export type Frame = Record<string, unknown> & { t: string };

export interface HostClient {
  socket: Socket;
  frames: Frame[];
  closed: Promise<void>;
  send(frame: CoreToHostFrame | Record<string, unknown>): void;
  sendRaw(text: string): void;
  waitFor(predicate: (frame: Frame) => boolean, ms?: number, from?: number): Promise<Frame>;
  /** Sends a command and resolves with its ack. */
  command(frame: Record<string, unknown> & { t: string }, ms?: number): Promise<Frame>;
  close(): Promise<void>;
}

export interface TestHost {
  dir: string;
  projectDir: string;
  sessionId: string;
  token: string;
  socketPath: string;
  hostsDir: string;
  recordPath: string;
  child: ChildProcess;
  exit: Promise<number | null>;
  stderr(): string;
  /** Waits until the socket file exists. */
  waitForSocket(ms?: number): Promise<void>;
  connect(token?: string | null): Promise<HostClient>;
  /** The fake CLI's recorded argv/env (once it started). */
  record(): { argv: string[]; env: Record<string, string>; pid: number; ppid: number; cwd: string };
  /** The fake CLI's permission answers, one JSON object per line. */
  answers(): Array<Record<string, unknown>>;
  kill(): Promise<void>;
  dispose(): Promise<void>;
}

export interface StartHostOptions {
  spec?: Partial<HostSpec>;
  env?: Record<string, string>;
  /** Reuse another host's dir and session (second host for the same session). */
  same?: TestHost;
}

export async function startHost(options: StartHostOptions = {}): Promise<TestHost> {
  const same = options.same;
  const dir = same?.dir ?? realpathSync(shortTmpDir("ah-h-"));
  const projectDir = join(dir, "proj");
  const hostsDir = join(dir, "hosts");
  const logDir = join(dir, "logs");
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });
  const tokenPath = join(dir, "host.token");
  const token = same?.token ?? randomBytes(32).toString("base64url");
  if (!same) writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  const sessionId = same?.sessionId ?? randomUUID();
  const recordPath = join(dir, `record-${randomUUID().slice(0, 8)}.json`);
  const spec: HostSpec = {
    v: 1,
    sessionId,
    mode: "launch",
    projectRoot: projectDir,
    cwd: projectDir,
    claudeBin: FAKE_CLAUDE,
    hostsDir,
    tokenPath,
    idleStopMin: 60,
    logDir,
    coreDev: false,
    ...options.spec,
  };
  const child = spawn(process.execPath, ["--conditions=development", HOST_MAIN], {
    cwd: projectDir,
    detached: true,
    stdio: ["pipe", "ignore", "pipe"],
    env: { ...process.env, FAKE_CLAUDE_RECORD: recordPath, ...options.env },
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const exit = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  child.stdin?.end(`${JSON.stringify(spec)}\n`);
  const socketPath = join(hostsDir, `${sessionId}.sock`);

  const host: TestHost = {
    dir,
    projectDir,
    sessionId,
    token,
    socketPath,
    hostsDir,
    recordPath,
    child,
    exit,
    stderr: () => stderr,
    async waitForSocket(ms = 20_000) {
      const deadline = Date.now() + ms;
      while (!existsSync(socketPath)) {
        if (child.exitCode !== null) throw new Error(`host exited ${child.exitCode}: ${stderr}`);
        if (Date.now() > deadline) throw new Error("no host socket");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    },
    async connect(withToken: string | null = token) {
      await host.waitForSocket();
      // A stale file may still be there until this host replaces it.
      const deadline = Date.now() + 15_000;
      let client: HostClient;
      for (;;) {
        try {
          client = await openClient(socketPath);
          break;
        } catch (error) {
          if (Date.now() > deadline) throw error;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      if (withToken !== null) {
        client.send({
          t: "hello",
          v: HOST_PROTOCOL_VERSION,
          token: withToken,
          coreEpoch: "ep_test",
        });
      }
      return client;
    },
    record() {
      return JSON.parse(readFileSync(recordPath, "utf8"));
    },
    answers() {
      const path = `${recordPath}.answers`;
      if (!existsSync(path)) return [];
      return readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line));
    },
    async kill() {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-(child.pid as number), "SIGKILL");
        } catch {
          // gone
        }
      }
      await exit;
    },
    async dispose() {
      await host.kill();
      if (!same) rmSync(dir, { recursive: true, force: true });
    },
  };
  return host;
}

export function openClient(socketPath: string): Promise<HostClient> {
  return new Promise((resolve, reject) => {
    const socket = connect({ path: socketPath });
    const frames: Frame[] = [];
    const waiters = new Set<() => void>();
    let seq = 0;
    const closed = new Promise<void>((done) => socket.once("close", () => done()));
    const splitter = new LineSplitter(
      (line) => {
        frames.push(JSON.parse(line) as Frame);
        for (const waiter of [...waiters]) waiter();
      },
      () => {},
    );
    socket.on("data", (data: Buffer) => splitter.push(data));
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.off("error", reject);
      socket.on("error", () => {});
      const client: HostClient = {
        socket,
        frames,
        closed,
        send(frame) {
          socket.write(encodeFrame(frame as CoreToHostFrame));
        },
        sendRaw(text) {
          socket.write(text);
        },
        waitFor(predicate, ms = 20_000, from = 0) {
          const find = () => frames.slice(from).find(predicate);
          const found = find();
          if (found) return Promise.resolve(found);
          return new Promise((done, fail) => {
            const check = () => {
              const hit = find();
              if (!hit) return;
              clearTimeout(timer);
              waiters.delete(check);
              done(hit);
            };
            const timer = setTimeout(() => {
              waiters.delete(check);
              fail(
                new Error(
                  `no matching frame within ${ms} ms: ${JSON.stringify(frames.map((f) => f.t))}`,
                ),
              );
            }, ms);
            waiters.add(check);
          });
        },
        command(frame, ms = 20_000) {
          seq += 1;
          const id = `c${seq}`;
          client.send({ ...frame, id });
          return client.waitFor((f) => f.t === "ack" && f.id === id, ms);
        },
        async close() {
          socket.end();
          socket.destroy();
          await closed;
        },
      };
      resolve(client);
    });
  });
}

/**
 * Connects after an earlier client closed. The host frees its single core slot only when it sees
 * the old socket close; a connection made before that gets `error: busy`, so retry until `ready`
 * (the core and the CLI do the same).
 */
export async function reconnect(host: TestHost, clients: HostClient[]): Promise<HostClient> {
  for (let attempt = 0; ; attempt += 1) {
    const next = await host.connect();
    clients.push(next);
    const first = await next.waitFor((f) => f.t === "ready" || f.t === "error");
    if (first.t === "ready") return next;
    if (first.code !== "busy" || attempt >= 100) {
      throw new Error(`host refused the connection: ${JSON.stringify(first)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Whether `pid` is alive (`kill(pid, 0)`). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function until(what: string, check: () => boolean, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
