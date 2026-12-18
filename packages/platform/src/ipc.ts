/**
 * Local endpoints per OS (FB-82 X8): the admin socket and the session hosts' sockets.
 *
 * POSIX keeps plain Unix sockets: a file whose mode (0600) is the access control, no token on
 * the transport. win32 has named pipes, which have no mode bits and are open to every local
 * user (and to remote clients), so nothing there proves who is on either end. A pipe therefore
 * gets a random name and a mutual HMAC handshake before any application byte, in either
 * direction (`AHP1`, below). The token itself is never sent: each proof binds the role, the pipe
 * name each side used and both nonces, so a proof cannot be replayed, relayed to another pipe
 * name or reflected to its sender.
 *
 * Handshake (ASCII lines, each at most 256 bytes, strict, one total deadline):
 *
 *     C: AHP1 <cn>            cn, sn: 32 random bytes, base64url
 *     S: AHP1 <sn> <HMAC-SHA256(token, "agent-hub-pipe/1\0server\0" name "\0" cn "\0" sn)>
 *     C: <HMAC-SHA256(token, "agent-hub-pipe/1\0client\0" name "\0" cn "\0" sn)>
 *     S: OK
 *
 * The client sends application data only after `OK`, so client bytes beyond a line are a
 * violation; the server's bytes after `OK` are handed back with `unshift`.
 *
 * Nothing here logs; a token, nonce, proof or pipe name never leaves through a message. Every
 * win32 branch is injectable (`platform`, `dial`) so macOS tests run it over Unix sockets.
 */
import { createHmac, randomBytes as nodeRandomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
import type { RequestOptions } from "node:http";
import {
  connect as netConnect,
  createServer as netCreateServer,
  type Server,
  Socket,
} from "node:net";
import { dirname, join } from "node:path";
import type { WinAcl } from "./acl.ts";
import { createFileGuard } from "./fs.ts";
import { osKind } from "./os.ts";

/** The whole handshake must finish within this. */
export const IPC_HANDSHAKE_MS = 5000;
/** More unauthenticated connections than this: the oldest one is dropped. */
export const IPC_MAX_UNAUTHENTICATED = 16;
/** The shortest token a pipe accepts. */
export const IPC_MIN_TOKEN_LENGTH = 32;
/** The file beside the admin socket's path that names the admin pipe (win32 only). */
export const ADMIN_ENDPOINT_FILE = "admin.endpoint";

const MAX_LINE = 256;
const PROOF_CONTEXT = "agent-hub-pipe/1";
const NAME_PATTERN = /^\\\\\.\\pipe\\agent-hub-(?:admin|host)-[0-9a-f]{64}$/;
const NONCE = "[A-Za-z0-9_-]{43}";
const SERVER_LINE = new RegExp(`^AHP1 (${NONCE}) (${NONCE})$`);
const CLIENT_HELLO = new RegExp(`^AHP1 (${NONCE})$`);
const CLIENT_PROOF = new RegExp(`^(${NONCE})$`);

export type PipeLabel = "admin" | "host";
export type PipeProbe = "live" | "absent" | "stale";

export interface IpcServerOptions {
  address: string;
  token: string;
  /** POSIX: every connection. Pipes: only a connection that proved the token (paused until this returns). */
  onConnection: (socket: Socket) => void;
  /** Pipes: a connection dropped before the token was proved; once per reason. Reasons only, no secrets. */
  onRefused?: (reason: string) => void;
}

export interface PublishedEndpoint {
  address: string;
  token: string;
}

export interface Ipc {
  /** True on win32: named pipes with a handshake. */
  readonly pipes: boolean;
  /** `\\.\pipe\agent-hub-<label>-<32 random bytes, hex>`. */
  newPipeName(label: PipeLabel): string;
  createServer(options: IpcServerOptions): Server;
  /** POSIX: listen, then chmod 0600. Rejects with the listen error (`EADDRINUSE` when taken). */
  listen(server: Server, address: string): Promise<void>;
  /**
   * Returns the socket at once; a failure is its own `error`/`close` event (`ENOENT`,
   * `ECONNREFUSED`, `EPEERAUTH`, `ETIMEDOUT`). Attach `data` inside `onReady` (POSIX: `connect`).
   */
  connect(address: string, token: string, onReady: () => void, timeoutMs?: number): Socket;
  probe(address: string, token: string, timeoutMs?: number): Promise<PipeProbe>;
  /** POSIX: something exists at the path. Pipes: false, never opened to look. */
  fileExists(address: string): boolean;
  /** `rmSync` force on POSIX; nothing for pipes. */
  removeStale(address: string): void;
  /** Removes a socket file (only a socket), never throws; nothing for pipes. */
  cleanup(address: string): void;
  /** Pipes only: writes `admin.endpoint` beside `sock`. */
  publish(sock: string, endpoint: PublishedEndpoint): void;
  /** Pipes only: null when there is no file; throws `EPEERAUTH` for a malformed one. POSIX: null. */
  readPublished(sock: string): PublishedEndpoint | null;
  /** Pipes only: removes the file while it names `address`. */
  unpublish(sock: string, address: string): void;
  /** For `http.request`: `{ socketPath }` on POSIX, a `createConnection` through the handshake on pipes. */
  httpOptions(sock: string, timeoutMs?: number): RequestOptions;
}

export interface IpcDeps {
  platform?: string;
  /** win32: the access-list tool the file guard uses (tests inject a stub). */
  acl?: WinAcl;
  /** Maps a pipe name to what is dialled and listened on (tests: a short Unix socket path). */
  dial?: (address: string) => string;
  randomBytes?: (size: number) => Buffer;
  handshakeMs?: number;
  maxUnauthenticated?: number;
  /** Test seam for the POSIX chmod 0600 after listen. */
  chmodSync?: (path: string, mode: number) => void;
}

function coded(code: string, message = code): Error {
  return Object.assign(new Error(message), { code });
}

/** Strips the pipe name from a raw net error, in place: only the `code` stays (message = code). */
function scrubbed<T extends Error>(error: T): T {
  const code = (error as NodeJS.ErrnoException).code ?? "error";
  const loose = error as unknown as Record<string, unknown>;
  loose.message = code;
  loose.stack = `${error.name}: ${code}`;
  delete loose.address;
  delete loose.path;
  return error;
}

function b64url(bytes: Buffer): string {
  return bytes.toString("base64url");
}

/** True for a name `newPipeName` could have made. */
export function isPipeName(value: unknown): value is string {
  return typeof value === "string" && NAME_PATTERN.test(value);
}

function proof(token: string, role: "server" | "client", name: string, cn: string, sn: string) {
  return createHmac("sha256", token)
    .update(`${PROOF_CONTEXT}\0${role}\0${name}\0${cn}\0${sn}`)
    .digest();
}

function sameBytes(given: string, expected: Buffer): boolean {
  const a = Buffer.from(given, "base64url");
  return a.length === expected.length && timingSafeEqual(a, expected);
}

/** One line (`\n`-terminated, at most `MAX_LINE`) out of `buffer`, or null while incomplete. */
function takeLine(buffer: Buffer): { line: string; rest: Buffer } | "overflow" | null {
  const end = buffer.indexOf(0x0a);
  if (end === -1) return buffer.length > MAX_LINE ? "overflow" : null;
  if (end > MAX_LINE) return "overflow";
  return { line: buffer.subarray(0, end).toString("latin1"), rest: buffer.subarray(end + 1) };
}

export function createIpc(deps: IpcDeps = {}): Ipc {
  const pipes = osKind(deps.platform) === "win32";
  const dial = deps.dial ?? ((address: string) => address);
  const random = deps.randomBytes ?? nodeRandomBytes;
  const handshakeMs = deps.handshakeMs ?? IPC_HANDSHAKE_MS;
  const maxUnauthenticated = deps.maxUnauthenticated ?? IPC_MAX_UNAUTHENTICATED;
  const guard = createFileGuard({
    platform: deps.platform,
    ...(deps.chmodSync ? { chmodSync: deps.chmodSync } : {}),
    ...(deps.acl ? { acl: deps.acl } : {}),
  });
  const endpointPath = (sock: string): string => join(dirname(sock), ADMIN_ENDPOINT_FILE);

  const newPipeName = (label: PipeLabel): string =>
    `\\\\.\\pipe\\agent-hub-${label}-${random(32).toString("hex")}`;

  const createServer = (options: IpcServerOptions): Server => {
    if (!pipes) return netCreateServer(options.onConnection);
    const { address, token } = options;
    if (token.length < IPC_MIN_TOKEN_LENGTH) throw new TypeError("ipc token too short");
    const pending = new Set<Socket>();
    const reported = new Set<string>();
    const refused = (reason: string): void => {
      if (reported.has(reason)) return;
      reported.add(reason);
      options.onRefused?.(reason);
    };
    const server = netCreateServer((socket) => {
      while (pending.size >= maxUnauthenticated) {
        const oldest = pending.values().next().value as Socket;
        pending.delete(oldest);
        refused("flood");
        oldest.destroy();
      }
      pending.add(socket);
      let buffer: Buffer = Buffer.alloc(0);
      let stage: "hello" | "proof" | "done" = "hello";
      let cn = "";
      let sn = "";
      const timer = setTimeout(() => drop("timeout"), handshakeMs);
      timer.unref();
      const detach = (): void => {
        clearTimeout(timer);
        pending.delete(socket);
        socket.off("data", onData);
        socket.off("close", onClose);
        // `onError` stays: after the handshake it does nothing, and no moment is left without a
        // listener (an unheard `error` would end the process).
      };
      const drop = (reason: string): void => {
        if (stage === "done") return;
        stage = "done";
        detach();
        refused(reason);
        socket.destroy();
      };
      const onClose = (): void => drop("closed");
      const onError = (): void => drop("error");
      const onData = (data: Buffer): void => {
        if (stage === "done") return;
        buffer = buffer.length === 0 ? data : Buffer.concat([buffer, data]);
        const taken = takeLine(buffer);
        if (taken === null) return;
        if (taken === "overflow") {
          drop("overflow");
          return;
        }
        // The client sends nothing past a line until it has seen the server's answer.
        if (taken.rest.length > 0) {
          drop("extra_bytes");
          return;
        }
        buffer = Buffer.alloc(0);
        if (stage === "hello") {
          const hello = CLIENT_HELLO.exec(taken.line);
          if (!hello) {
            drop("bad_hello");
            return;
          }
          cn = hello[1] as string;
          sn = b64url(random(32));
          const mine = b64url(proof(token, "server", address, cn, sn));
          stage = "proof";
          socket.write(`AHP1 ${sn} ${mine}\n`);
          return;
        }
        const given = CLIENT_PROOF.exec(taken.line);
        if (!given || !sameBytes(given[1] as string, proof(token, "client", address, cn, sn))) {
          drop("bad_proof");
          return;
        }
        stage = "done";
        detach();
        socket.pause();
        socket.write("OK\n");
        options.onConnection(socket);
        socket.resume();
      };
      socket.on("error", onError);
      socket.on("data", onData);
      socket.on("close", onClose);
    });
    // `close` waits for every connection: one that never proved the token must not delay it.
    const close = server.close.bind(server);
    server.close = (callback) => {
      close(callback);
      for (const socket of [...pending]) socket.destroy();
      return server;
    };
    return server;
  };

  const listen = async (server: Server, address: string): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => reject(pipes ? scrubbed(error) : error);
      server.once("error", onError);
      server.listen({ path: dial(address) }, () => {
        server.off("error", onError);
        resolve();
      });
    });
    if (pipes) return;
    try {
      guard.secureFileSync(address);
    } catch (error) {
      // Before X8 the host's exit handler removed the file; the caller no longer owns it yet.
      try {
        if (lstatSync(address).isSocket()) rmSync(address);
      } catch {
        // gone already
      }
      throw error;
    }
  };

  const connect = (
    address: string,
    token: string,
    onReady: () => void,
    timeoutMs?: number,
  ): Socket => {
    if (!pipes) {
      const socket = netConnect({ path: address });
      socket.once("connect", onReady);
      return socket;
    }
    if (!isPipeName(address) || token.length < IPC_MIN_TOKEN_LENGTH) {
      const socket = new Socket();
      process.nextTick(() => socket.destroy(coded("EPEERAUTH")));
      return socket;
    }
    const socket = netConnect({ path: dial(address) });
    // First in line: the caller's listeners (and the CLI's message) see only the code.
    socket.prependListener("error", scrubbed);
    let buffer: Buffer = Buffer.alloc(0);
    let stage: "server" | "ok" | "done" = "server";
    let cn = "";
    const timer = setTimeout(() => fail(coded("ETIMEDOUT")), timeoutMs ?? handshakeMs);
    timer.unref();
    const detach = (): void => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("close", onEarlyClose);
    };
    const fail = (error: Error): void => {
      if (stage === "done") return;
      stage = "done";
      detach();
      socket.destroy(error);
    };
    const onEarlyClose = (): void => {
      stage = "done";
      detach();
    };
    const onData = (data: Buffer): void => {
      if (stage === "done") return;
      buffer = buffer.length === 0 ? data : Buffer.concat([buffer, data]);
      const taken = takeLine(buffer);
      if (taken === null) return;
      if (taken === "overflow") {
        fail(coded("EPEERAUTH"));
        return;
      }
      if (stage === "server") {
        // The server speaks again only after it has our proof.
        if (taken.rest.length > 0) {
          fail(coded("EPEERAUTH"));
          return;
        }
        const answer = SERVER_LINE.exec(taken.line);
        const sn = answer?.[1];
        const theirs = answer?.[2];
        if (
          sn === undefined ||
          theirs === undefined ||
          sn === cn ||
          !sameBytes(theirs, proof(token, "server", address, cn, sn))
        ) {
          fail(coded("EPEERAUTH"));
          return;
        }
        buffer = Buffer.alloc(0);
        stage = "ok";
        socket.write(`${b64url(proof(token, "client", address, cn, sn))}\n`);
        return;
      }
      if (taken.line !== "OK") {
        fail(coded("EPEERAUTH"));
        return;
      }
      stage = "done";
      detach();
      socket.pause();
      if (taken.rest.length > 0) socket.unshift(taken.rest);
      onReady();
      socket.resume();
    };
    socket.on("data", onData);
    socket.once("close", onEarlyClose);
    socket.once("connect", () => {
      cn = b64url(random(32));
      socket.write(`AHP1 ${cn}\n`);
    });
    return socket;
  };

  const probe = (address: string, token: string, timeoutMs?: number): Promise<PipeProbe> => {
    if (!pipes) {
      try {
        lstatSync(address);
      } catch {
        return Promise.resolve("absent");
      }
      return new Promise((resolve) => {
        const socket = netConnect({ path: address });
        let settled = false;
        const done = (result: PipeProbe): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          resolve(result);
        };
        // A connect that hangs means something holds the path: never treat it as free.
        const timer =
          timeoutMs === undefined ? undefined : setTimeout(() => done("live"), timeoutMs);
        socket.once("connect", () => done("live"));
        socket.once("error", (error: NodeJS.ErrnoException) =>
          done(error.code === "ENOENT" ? "absent" : "stale"),
        );
      });
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (result: PipeProbe): void => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(result);
      };
      const socket = connect(address, token, () => done("live"), timeoutMs);
      socket.on("error", (error: NodeJS.ErrnoException) =>
        done(error.code === "ENOENT" ? "absent" : "stale"),
      );
      socket.on("close", () => done("stale"));
    });
  };

  const readPublished = (sock: string): PublishedEndpoint | null => {
    if (!pipes) return null;
    let text: string;
    try {
      text = readFileSync(endpointPath(sock), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw coded("EPEERAUTH");
    }
    try {
      const raw = JSON.parse(text) as { v?: unknown; address?: unknown; token?: unknown };
      if (
        raw.v === 1 &&
        isPipeName(raw.address) &&
        typeof raw.token === "string" &&
        raw.token.length >= IPC_MIN_TOKEN_LENGTH
      ) {
        return { address: raw.address, token: raw.token };
      }
    } catch {
      // falls through
    }
    throw coded("EPEERAUTH");
  };

  const httpOptions = (sock: string, timeoutMs?: number): RequestOptions => {
    if (!pipes) return { socketPath: sock };
    return {
      createConnection: (_options, oncreate) => {
        let published: PublishedEndpoint | null;
        try {
          published = readPublished(sock);
        } catch (error) {
          oncreate(error as Error, undefined as never);
          return undefined;
        }
        if (published === null) {
          oncreate(coded("ENOENT", "ENOENT: no admin endpoint"), undefined as never);
          return undefined;
        }
        let answered = false;
        const socket: Socket = connect(
          published.address,
          published.token,
          () => {
            answered = true;
            oncreate(null, socket);
          },
          timeoutMs,
        );
        socket.on("error", (error) => {
          if (answered) return;
          answered = true;
          oncreate(error, undefined as never);
        });
        socket.on("close", () => {
          if (answered) return;
          answered = true;
          oncreate(coded("ECONNRESET"), undefined as never);
        });
        return undefined;
      },
    };
  };

  return {
    pipes,
    newPipeName,
    createServer,
    listen,
    connect,
    probe,
    fileExists: (address) => !pipes && existsSync(address),
    removeStale: (address) => {
      if (!pipes) rmSync(address, { force: true });
    },
    cleanup: (address) => {
      if (pipes) return;
      try {
        if (lstatSync(address).isSocket()) rmSync(address);
      } catch {
        // Gone already, or not ours to remove.
      }
    },
    publish: (sock, endpoint) => {
      if (!pipes) return;
      const body = JSON.stringify({ v: 1, address: endpoint.address, token: endpoint.token });
      guard.writeAtomic(endpointPath(sock), Buffer.from(`${body}\n`), 0o600);
    },
    readPublished,
    unpublish: (sock, address) => {
      if (!pipes) return;
      try {
        if (readPublished(sock)?.address === address) rmSync(endpointPath(sock), { force: true });
      } catch {
        // Malformed or unreadable: not ours to remove.
      }
    },
    httpOptions,
  };
}

/** The endpoints of the running process. */
export const ipc: Ipc = createIpc();
