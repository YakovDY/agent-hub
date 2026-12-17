/**
 * The host's socket (AD-39, AD-44): `<hostsDir>/<sessionId>.sock`, mode 0600, which is also the
 * session's lock. One core connection at a time (a second one gets `error busy` and is
 * closed); its first frame must be `hello` with the host token within 5 s (else
 * `error unauthenticated`); every command frame is answered by one `ack`; `ping` every 25 s
 * either way and a peer silent for 60 s is dropped (the host keeps running).
 */
import { timingSafeEqual } from "node:crypto";
import { lstatSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import {
  type AckFrame,
  CoreToHostFrame,
  encodeFrame,
  HelloFrame,
  HOST_HELLO_TIMEOUT_MS,
  HOST_PEER_TIMEOUT_MS,
  HOST_PING_MS,
  HOST_PROTOCOL_VERSION,
  type HostCommandFrame,
  type HostToCoreFrame,
  LineSplitter,
  type ReadyFrame,
} from "@agent-hub/contract/host";
import { fileGuard } from "@agent-hub/platform/fs";
import type { HostLog } from "./log.ts";

export interface HostServerOptions {
  socketPath: string;
  token: string;
  log: HostLog;
  /** The `ready` frame for an authenticated connection. */
  ready: () => ReadyFrame;
  /** FB-24: a frame sent right after `ready` (the current command list), when there is one. */
  afterReady?: () => HostToCoreFrame | null;
  onCommand: (frame: HostCommandFrame) => Promise<AckFrame> | AckFrame;
  timings?: Partial<{ helloMs: number; pingMs: number; peerTimeoutMs: number }>;
}

/** What is at the socket path: a live host, a stale file, or nothing. */
export function probeSocket(path: string): Promise<"live" | "stale" | "absent"> {
  try {
    lstatSync(path);
  } catch {
    return Promise.resolve("absent");
  }
  return new Promise((resolve) => {
    const socket = connect({ path });
    socket.once("connect", () => {
      socket.destroy();
      resolve("live");
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      resolve(error.code === "ENOENT" ? "absent" : "stale");
    });
  });
}

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

interface Connection {
  socket: Socket;
  authenticated: boolean;
  refused: boolean;
  lastSeen: number;
  helloTimer: NodeJS.Timeout | null;
}

export class HostServer {
  private readonly options: HostServerOptions;
  private readonly server: Server;
  private core: Connection | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private lastTick = Date.now();
  /** The socket file is ours: remove it on exit. */
  owned = false;

  constructor(options: HostServerOptions) {
    this.options = options;
    this.server = createServer((socket) => this.accept(socket));
  }

  /**
   * Takes the lock and listens: a live socket at the path means another host holds the
   * session (`locked`); a stale file is unlinked first. The socket is chmod 0600.
   */
  async listen(): Promise<"ok" | "locked"> {
    const { socketPath, log } = this.options;
    const found = await probeSocket(socketPath);
    if (found === "live") return "locked";
    if (found === "stale") {
      log.info("stale_socket_removed", {});
      rmSync(socketPath, { force: true });
    }
    const listened = await new Promise<"ok" | "locked">((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        if (error.code === "EADDRINUSE") resolve("locked");
        else reject(error);
      };
      this.server.once("error", onError);
      this.server.listen({ path: socketPath }, () => {
        this.server.off("error", onError);
        resolve("ok");
      });
    });
    if (listened === "locked") return "locked";
    this.owned = true;
    fileGuard.secureFileSync(socketPath);
    const pingMs = this.options.timings?.pingMs ?? HOST_PING_MS;
    this.lastTick = Date.now();
    this.pingTimer = setInterval(() => this.tick(), pingMs);
    this.pingTimer.unref();
    return "ok";
  }

  /** Sends a frame to the authenticated core, if one is connected. */
  send(frame: HostToCoreFrame): void {
    const core = this.core;
    if (!core?.authenticated || core.socket.destroyed) return;
    core.socket.write(encodeFrame(frame));
  }

  /** Ends the core connection (after flushing) and stops listening. */
  async close(): Promise<void> {
    if (this.pingTimer) clearInterval(this.pingTimer);
    const core = this.core;
    this.core = null;
    if (core && !core.socket.destroyed) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500);
        core.socket.end(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      core.socket.destroy();
    }
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.removeSocket();
  }

  /** Removes the socket file when it is ours (sync; safe in `exit` handlers). */
  removeSocket(): void {
    if (!this.owned) return;
    this.owned = false;
    try {
      if (lstatSync(this.options.socketPath).isSocket()) rmSync(this.options.socketPath);
    } catch {
      // gone already
    }
  }

  /**
   * One heartbeat tick (`now` injectable for tests). A tick far later than its interval
   * (more than 2× `pingMs`: timers were suspended, e.g. the Mac slept) only resets the
   * silence baseline and pings; the core is dropped only after a full peer timeout of silence
   * measured while timers ran.
   */
  tick(now = Date.now()): void {
    const pingMs = this.options.timings?.pingMs ?? HOST_PING_MS;
    const late = now - this.lastTick > 2 * pingMs;
    this.lastTick = now;
    const core = this.core;
    if (!core?.authenticated) return;
    const timeout = this.options.timings?.peerTimeoutMs ?? HOST_PEER_TIMEOUT_MS;
    if (late) {
      core.lastSeen = now;
    } else if (now - core.lastSeen > timeout) {
      this.options.log.warn("core_silent_dropped", {});
      core.socket.destroy();
      return;
    }
    core.socket.write(encodeFrame({ t: "ping" }));
  }

  private accept(socket: Socket): void {
    const { log } = this.options;
    if (this.core !== null) {
      log.info("core_refused", { code: "busy" });
      socket.on("error", () => {});
      // Drain and drop it: a paused socket never sees the peer's EOF, so it would stay open
      // and keep `close()` (and the host's exit) waiting.
      socket.resume();
      socket.end(encodeFrame({ t: "error", code: "busy" }));
      setTimeout(() => socket.destroy(), 200).unref();
      return;
    }
    const connection: Connection = {
      socket,
      authenticated: false,
      refused: false,
      lastSeen: Date.now(),
      helloTimer: null,
    };
    this.core = connection;
    const refuse = (code: string) => {
      if (connection.refused) return;
      connection.refused = true;
      log.info("core_refused", { code });
      if (connection.helloTimer) clearTimeout(connection.helloTimer);
      // A refused connection no longer holds the core slot, even before it closes.
      if (this.core === connection) this.core = null;
      socket.end(encodeFrame({ t: "error", code }));
      setTimeout(() => socket.destroy(), 200).unref();
    };
    connection.helloTimer = setTimeout(
      () => refuse("unauthenticated"),
      this.options.timings?.helloMs ?? HOST_HELLO_TIMEOUT_MS,
    );
    const splitter = new LineSplitter(
      (line) => this.onLine(connection, line, refuse),
      () => {
        log.warn("frame_too_large", {});
        if (!connection.authenticated) refuse("unauthenticated");
      },
    );
    socket.on("data", (data: Buffer) => {
      connection.lastSeen = Date.now();
      splitter.push(data);
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      if (connection.helloTimer) clearTimeout(connection.helloTimer);
      if (this.core === connection) {
        this.core = null;
        if (connection.authenticated) log.info("core_disconnected", {});
      }
    });
  }

  private onLine(connection: Connection, line: string, refuse: (code: string) => void): void {
    const { log } = this.options;
    if (connection.refused) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      raw = null;
    }
    if (!connection.authenticated) {
      const hello = HelloFrame.safeParse(raw);
      if (!hello.success || !sameToken(hello.data.token, this.options.token)) {
        refuse("unauthenticated");
        return;
      }
      if (hello.data.v !== HOST_PROTOCOL_VERSION) {
        refuse("version_unsupported");
        return;
      }
      connection.authenticated = true;
      if (connection.helloTimer) clearTimeout(connection.helloTimer);
      connection.helloTimer = null;
      log.info("core_connected", { coreEpoch: hello.data.coreEpoch });
      connection.socket.write(encodeFrame(this.options.ready()));
      // FB-24: a new connection gets the current command list right after `ready`.
      const commands = this.options.afterReady?.() ?? null;
      if (commands !== null) connection.socket.write(encodeFrame(commands));
      return;
    }
    const parsed = CoreToHostFrame.safeParse(raw);
    if (!parsed.success) {
      const id = (raw as { id?: unknown } | null)?.id;
      log.warn("bad_frame", {});
      if (typeof id === "string") {
        this.reply(connection, { t: "ack", id, ok: false, code: "bad_frame", detail: null });
      }
      return;
    }
    const frame = parsed.data;
    switch (frame.t) {
      case "ping":
        this.reply(connection, { t: "pong" });
        return;
      case "pong":
      case "hello":
        return;
      default:
        void Promise.resolve(this.options.onCommand(frame))
          .then((ack) => {
            log.info("command", { t: frame.t, id: frame.id, ok: ack.ok, code: ack.code });
            this.reply(connection, ack);
          })
          .catch(() => {
            this.reply(connection, {
              t: "ack",
              id: frame.id,
              ok: false,
              code: "sdk_error",
              detail: null,
            });
          });
    }
  }

  private reply(connection: Connection, frame: HostToCoreFrame): void {
    if (connection.socket.destroyed) return;
    connection.socket.write(encodeFrame(frame));
  }
}
