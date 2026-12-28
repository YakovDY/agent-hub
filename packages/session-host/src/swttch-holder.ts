/**
 * FB-7: the session host announces itself to Swttch as the holder of its session.
 *
 * Once ready, the host writes `<registryDir>/<claudePid>.json` (Swttch's CLI-registry entry
 * shape) and serves Swttch's control route on 127.0.0.1 (random port, random token), so a
 * Swttch tab shows the session as held by another backend, forwards to it and offers "Take
 * over", which calls `release`. Modelled on `spikes/fb7-probe/holder-shim.mjs` (Swttch 0.39).
 *
 * The route answers `capabilities`, `activity`, `send_message`, `interrupt`, `await_turn_end`
 * and `release`; every other action is a 400. The token never leaves this module (not logged,
 * not in a frame or the spec); logs hold ids and codes only (C9). The registry dir is never
 * created; only entries written by a session host (`owner.argv1` with the host prefix) are ever
 * touched, and only dead ones are swept.
 */

import { execFile } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { isAlive as platformIsAlive } from "@agent-hub/platform/lifecycle";
import type { HolderActivity } from "./host.ts";
import type { HostLog } from "./log.ts";
import { SWTTCH_HOLDER_OWNER_PREFIX } from "./protocol/v1.ts";

/** Largest request body the route reads. */
export const ROUTE_MAX_BODY_BYTES = 1024 * 1024;
/** `await_turn_end` waits at most this long (Swttch's own cap). */
export const AWAIT_TURN_END_MAX_MS = 55_000;
/** `close()` waits this long for in-flight replies before cutting connections. */
const CLOSE_GRACE_MS = 2_000;

/** What the route needs from the session host. */
export interface HolderHost {
  holderActivity(): HolderActivity;
  holderSend(text: string): "ok" | "busy" | "stopping";
  holderInterrupt(): Promise<void>;
  awaitTurnEnd(after: number, ms: number): Promise<{ ended: boolean; turnEnds: number }>;
  release(interrupt: boolean): Promise<void>;
}

export interface SwttchHolderOptions {
  registryDir: string;
  sessionId: string;
  /** The agent's working directory (`spec.cwd`). */
  cwd: string;
  host: HolderHost;
  log: HostLog;
  /** The host's own pid (`process.pid`). */
  ownerPid?: number;
  /** `ps -o args= -p <pid>` output, or null when unreadable. */
  ps?: (pid: number) => Promise<string | null>;
  isAlive?: (pid: number) => boolean;
  now?: () => number;
}

/** `owner.argv1` of a host's entry: its `process.title`, which `ps` shows on macOS. */
export function holderArgv1(sessionId: string): string {
  return `${SWTTCH_HOLDER_OWNER_PREFIX}${sessionId.slice(0, 8)}`;
}

/**
 * A host's process title: `holderArgv1`, and from a bundle the version after it. An update keeps
 * the version folder a title names (`cli` `update-deps.ts`).
 */
export function hostTitle(sessionId: string, version: string | null): string {
  const argv1 = holderArgv1(sessionId);
  return version === null ? argv1 : `${argv1} ${version}`;
}

function psArgs(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("ps", ["-o", "args=", "-p", String(pid)], { timeout: 3000 }, (error, stdout) => {
      resolve(error ? null : stdout.trim());
    });
  });
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export class SwttchHolder {
  private readonly options: SwttchHolderOptions;
  private readonly token = randomBytes(24).toString("hex");
  private server: Server | null = null;
  private entryPath: string | null = null;
  private closed = false;
  private readonly inflight = new Set<Promise<void>>();

  constructor(options: SwttchHolderOptions) {
    this.options = options;
  }

  /** Whether an entry is currently registered. */
  get registered(): boolean {
    return this.entryPath !== null;
  }

  /** Registers for `claudePid`; resolves false (and logs a reason code) when it does not. */
  async start(claudePid: number): Promise<boolean> {
    const { log, registryDir, sessionId } = this.options;
    const skip = (reason: string) => {
      log.warn("swttch_holder_skipped", { reason });
      return false;
    };
    try {
      if (!statSync(registryDir).isDirectory()) return skip("registry_dir_missing");
    } catch {
      return skip("registry_dir_missing");
    }
    const ownerPid = this.options.ownerPid ?? process.pid;
    const argv1 = holderArgv1(sessionId);
    const ps = this.options.ps ?? psArgs;
    const [ownerArgs, cliArgs] = [await ps(ownerPid), await ps(claudePid)];
    if (ownerArgs === null || !ownerArgs.includes(argv1)) return skip("owner_args_mismatch");
    if (cliArgs === null || !cliArgs.includes(sessionId)) return skip("cli_args_mismatch");
    if (this.closed) return false;

    this.sweepStale();

    const server = createServer((req, res) => this.route(req, res));
    server.on("clientError", (_error, socket) => socket.destroy());
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
    } catch {
      return skip("listen_failed");
    }
    if (this.closed) {
      server.close();
      return false;
    }
    this.server = server;
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const now = this.options.now ?? Date.now;
    const entry = {
      pid: claudePid,
      sessionId,
      workingDir: this.options.cwd,
      startedAt: new Date(now()).toISOString(),
      owner: { pid: ownerPid, argv1 },
      control: { port, token: this.token },
    };
    const finalPath = join(registryDir, `${claudePid}.json`);
    const tempPath = join(registryDir, `.${claudePid}.${randomBytes(4).toString("hex")}.tmp`);
    try {
      writeFileSync(tempPath, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600 });
      renameSync(tempPath, finalPath);
    } catch (error) {
      rmSync(tempPath, { force: true });
      server.close();
      this.server = null;
      return skip(`write_failed_${String((error as NodeJS.ErrnoException).code ?? "unknown")}`);
    }
    this.entryPath = finalPath;
    log.info("swttch_holder_registered", { claudePid });
    return true;
  }

  /** Removes the entry; synchronous so the `exit` handler can use it. Idempotent. */
  removeEntrySync(): void {
    const path = this.entryPath;
    this.entryPath = null;
    if (path !== null) rmSync(path, { force: true });
  }

  /**
   * Removes the entry, lets answered requests (a `release` reply) go out, closes the route.
   * Never throws.
   */
  async close(): Promise<void> {
    this.closed = true;
    const wasRegistered = this.entryPath !== null;
    this.removeEntrySync();
    const server = this.server;
    this.server = null;
    if (wasRegistered) this.options.log.info("swttch_holder_removed", {});
    if (server === null) return;
    const closing = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeIdleConnections();
    let timer: NodeJS.Timeout | undefined;
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_GRACE_MS);
    });
    await Promise.race([Promise.all([...this.inflight]).then(() => closing), grace]);
    clearTimeout(timer);
    server.closeAllConnections();
  }

  /** Removes the entries of dead session hosts (a crashed host leaves one behind). */
  private sweepStale(): void {
    const { registryDir, log } = this.options;
    const isAlive = this.options.isAlive ?? platformIsAlive;
    let names: string[];
    try {
      names = readdirSync(registryDir).filter((name) => name.endsWith(".json"));
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(registryDir, name);
      try {
        const raw = JSON.parse(readFileSync(path, "utf8")) as {
          owner?: { pid?: unknown; argv1?: unknown };
        };
        const owner = raw.owner;
        if (
          typeof owner?.argv1 !== "string" ||
          !owner.argv1.startsWith(SWTTCH_HOLDER_OWNER_PREFIX) ||
          typeof owner.pid !== "number"
        ) {
          continue;
        }
        if (isAlive(owner.pid)) continue;
        rmSync(path, { force: true });
        log.info("swttch_holder_stale_removed", {});
      } catch {
        // Not ours or unreadable: leave it alone.
      }
    }
  }

  // --- route --------------------------------------------------------------------------------

  private route(req: IncomingMessage, res: ServerResponse): void {
    const reply = (status: number, body: Record<string, unknown>) => {
      if (res.writableEnded) return;
      res.writeHead(status, { "content-type": "application/json", connection: "close" });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "POST" || req.url !== "/internal/session-control") {
      reply(404, { error: "not found" });
      req.resume();
      return;
    }
    const given = req.headers["x-ccg-token"];
    if (typeof given !== "string" || !timingSafeEqual(digest(given), digest(this.token))) {
      this.options.log.warn("route_refused", { code: "bad_token" });
      reply(401, { error: "Unauthorized" });
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (chunk: Buffer) => {
      if (tooBig) return;
      size += chunk.length;
      if (size > ROUTE_MAX_BODY_BYTES) {
        tooBig = true;
        chunks.length = 0;
        reply(413, { error: "Body too large" });
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", () => {});
    req.on("end", () => {
      if (tooBig) return;
      const work = this.handle(Buffer.concat(chunks).toString("utf8"), reply).catch(() => {
        reply(500, { error: "Internal error" });
      });
      this.inflight.add(work);
      void work.finally(() => this.inflight.delete(work));
    });
  }

  private async handle(
    raw: string,
    reply: (status: number, body: Record<string, unknown>) => void,
  ): Promise<void> {
    const { host, log, sessionId } = this.options;
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch {
      reply(400, { error: "Body is not valid JSON" });
      return;
    }
    const action = body.action;
    if (action === "capabilities") {
      reply(200, {
        ok: true,
        actions: ["interrupt", "send_message", "activity", "await_turn_end", "release"],
      });
      return;
    }
    if (body.sessionId !== sessionId) {
      reply(404, { error: "This backend holds no process for that session" });
      return;
    }
    if (action !== "activity") {
      log.info("swttch_route", { action: typeof action === "string" ? action.slice(0, 40) : null });
    }
    switch (action) {
      case "activity":
        reply(200, { ok: true, ...host.holderActivity() });
        return;
      case "send_message": {
        const attachments = body.attachments;
        if (typeof body.text !== "string" || body.text === "") {
          reply(400, { error: "text is required" });
          return;
        }
        if (Array.isArray(attachments) && attachments.length > 0) {
          reply(400, { error: "Attachments are not supported" });
          return;
        }
        const result = host.holderSend(body.text);
        if (result === "ok") reply(200, { ok: true });
        else reply(409, { error: "The CLI is not accepting input right now" });
        return;
      }
      case "interrupt":
        await host.holderInterrupt();
        reply(200, { ok: true });
        return;
      case "await_turn_end": {
        const after =
          typeof body.after === "number" && Number.isFinite(body.after) ? body.after : 0;
        const wait =
          typeof body.waitMs === "number" && Number.isFinite(body.waitMs)
            ? Math.max(0, body.waitMs)
            : AWAIT_TURN_END_MAX_MS;
        const result = await host.awaitTurnEnd(after, Math.min(wait, AWAIT_TURN_END_MAX_MS));
        reply(200, { ok: true, ...result });
        return;
      }
      case "release":
        await host.release(body.interrupt === true);
        reply(200, { ok: true });
        return;
      default:
        reply(400, {
          error: `Unknown action: ${typeof action === "string" ? action.slice(0, 40) : ""}`,
        });
    }
  }
}
