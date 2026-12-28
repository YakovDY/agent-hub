/**
 * The way of the bytes (FB-83 R6, AD-124): a one-time address on `127.0.0.1` through which the
 * core moves a file to or from the other hub. The core asks for a ticket with `bytes.open` and
 * sends one request here; this side calls the other hub and pipes the body through, so that no
 * file is held in memory or written to a disk.
 *
 * - The listener binds `127.0.0.1` only, at the first ticket, and closes after a minute without
 *   a ticket or a transfer. A ticket is 256 random bits in a header, good for one request within
 *   60 s. A request without one is cut off with no answer, so a web page learns nothing.
 * - A body is complete or the connection is destroyed: never a cut file that looks whole.
 * - Nothing is repeated by itself, except one sign-in for a download.
 * - Of the other hub's answer only the status, a known error code, the length and whether the
 *   file changed are taken.
 *
 * Errors name a code; no ticket, name, path or title is written anywhere.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  type ClientRequest,
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import type { Writable } from "node:stream";
import {
  CORE_BYTES_FEATURE,
  ErrorCodes,
  UPLOAD_LIMITS,
  UPLOAD_NAME_HEADER,
  Upload,
} from "@agent-hub/contract";
import { BYTES_TICKET_HEADER, type OpArgs, type OpValue } from "@agent-hub/contract/provider/v2";
import { discardBody } from "@agent-hub/platform/linger";
import { REASON_OUTDATED, remoteSessionId } from "./forward.ts";
import { SYSTEM_TIMERS, type Timers } from "./http.ts";
import type { RemoteLink } from "./link.ts";
import { shiftTimes, tolerantParse } from "./parse.ts";
import { refusedByGateway } from "./road.ts";
import { notSent, refusal } from "./send.ts";

export const TICKET_MS = 60_000;
export const LISTENER_IDLE_MS = 60_000;
/** The other hub takes or gives nothing for this long. */
export const SILENCE_MS = 60_000;
/** It has all the bytes and does not answer. */
export const ANSWER_MS = 30_000;
/** This side's reader takes nothing for this long: it may not hold a slot for good. */
export const READER_MS = 2 * 60_000;
/**
 * The other hub learns of a cut upload a moment later and counts it until then, so the next one
 * waits that moment here instead of being refused there with its body already gone.
 */
export const RELEASE_MS = 1000;
/**
 * A file the other hub may refuse by its type (larger than any file but a video may be) starts
 * slowly: the head, enough to tell the type, then a piece every `HEAD_STEP_MS` for `HEAD_STEPS`
 * pieces. Behind `tailscale serve` an early answer is held back until more of the body comes and
 * the connection then closes at once; a fast writer meets that with a broken write and loses the
 * answer (measured: 16 of 40 without this, 0 of 40 with it).
 */
export const HEAD_BYTES = 256 * 1024;
export const HEAD_STEP_MS = 200;
export const HEAD_STEPS = 10;
/** At once, for one computer; uploads are what the other hub allows one device. */
export const UPLOAD_SLOTS = 3;
export const DOWNLOAD_SLOTS = 4;
/** Transfers of a kind that wait, unread, for a slot; more are refused. */
export const QUEUE_MAX = 20;
const MAX_TICKETS = 64;
const MAX_ERROR_BYTES = 4096;
const MAX_UPLOAD_ANSWER_BYTES = 64 * 1024;
const CHANGED_HEADER = "x-agent-hub-changed";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The other hub's codes that are passed on; any other is `channel_failed`. */
const CODES_THERE: ReadonlySet<string> = new Set([
  ErrorCodes.sessionNotFound,
  ErrorCodes.artifactNotFound,
  ErrorCodes.artifactMissing,
  ErrorCodes.fileNotFound,
  ErrorCodes.artifactTooLarge,
  ErrorCodes.uploadNotFound,
  ErrorCodes.uploadExpired,
  ErrorCodes.uploadBoundElsewhere,
  ErrorCodes.uploadTooLarge,
  ErrorCodes.uploadQuota,
  ErrorCodes.lengthRequired,
  ErrorCodes.rateLimited,
]);

export interface Bytes {
  open(args: OpArgs<"bytes.open">): Promise<OpValue<"bytes.open">>;
  stop(): void;
}

export interface BytesOptions {
  timers?: Timers;
}

type Args = OpArgs<"bytes.open">;

/** The other hub cannot be reached, or has to be updated first: thrown to the op. */
export function assertFilesThere(link: RemoteLink): void {
  const { link: state } = link.status;
  if (
    state === "outdated" ||
    (link.state !== null && !link.features.includes(CORE_BYTES_FEATURE))
  ) {
    throw refusal(409, ErrorCodes.machineOutdated, "The hub on that computer has to be updated.", {
      reason: REASON_OUTDATED,
    });
  }
  if (link.state === null || state === "offline" || state === "unpaired") throw notSent();
}

/** The path on the other hub's API v1. */
function pathThere(args: Args): string {
  const enc = encodeURIComponent;
  const sessionId = args.sessionId === undefined ? undefined : remoteSessionId(args.sessionId);
  const query = sessionId === undefined ? "" : `?sessionId=${enc(sessionId)}`;
  switch (args.kind) {
    case "upload":
      return `/api/v1/uploads${query}`;
    case "uploadContent":
      return `/api/v1/uploads/${enc(args.uploadId)}/content${query}`;
    case "artifact":
      return `/api/v1/artifacts/${enc(args.artifactId)}/content${query}`;
    case "file":
      // A lone surrogate cannot be percent-encoded.
      return `/api/v1/sessions/${enc(sessionId as string)}/file?path=${enc(args.path.toWellFormed())}`;
  }
}

/** One request of the core, from its arrival to the last byte or the first failure. */
class Transfer {
  /** Whether anything left for the other hub: after that it may have got it. */
  sent = false;
  /** The other hub answered, so it no longer counts this one. */
  answered = false;
  over = false;
  readonly response: ServerResponse;
  private readonly timers: Timers;
  private upstream: ClientRequest | null = null;
  private readonly watchers = new Set<() => void>();

  constructor(response: ServerResponse, timers: Timers) {
    this.response = response;
    this.timers = timers;
    // The core gave up (a browser that left, say): everything of this transfer goes.
    response.once("close", () => this.end());
  }

  attach(upstream: ClientRequest): void {
    this.upstream = upstream;
    upstream.on("error", () => {});
    if (this.over) upstream.destroy();
  }

  /** Ends it with a code the core can tell the user; after the headers there is only the cut. */
  fail(code: string): void {
    if (this.over) return;
    const { response } = this;
    if (response.headersSent || response.destroyed) response.destroy();
    else answer(response, code === ErrorCodes.rateLimited ? 429 : 502, { code });
    this.end();
  }

  /** The link to the other computer is gone. */
  lost(): void {
    this.fail(this.sent ? ErrorCodes.transferInterrupted : ErrorCodes.machineUnreachable);
  }

  end(): void {
    if (this.over) return;
    this.over = true;
    this.upstream?.destroy();
    for (const watcher of [...this.watchers]) watcher();
    this.watchers.clear();
  }

  onEnd(watcher: () => void): () => void {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  }

  /** A promise that also fails when the transfer ends, or after `ms` of nothing. */
  within<T>(ms: number | null, run: (done: (value: T) => void, failed: () => void) => void) {
    return new Promise<T>((resolve, reject) => {
      if (this.over) {
        reject(new Error("over"));
        return;
      }
      let timer: unknown = null;
      const settle = () => {
        if (timer !== null) this.timers.clearTimeout(timer);
        unwatch();
      };
      const failed = () => {
        settle();
        reject(new Error("failed"));
      };
      const unwatch = this.onEnd(failed);
      if (ms !== null) timer = this.timers.setTimeout(failed, ms);
      run((value) => {
        settle();
        resolve(value);
      }, failed);
    });
  }

  /**
   * Exactly `length` bytes of `source` into `sink`, never held: a slow `sink` pauses `source`.
   * The silence that counts is the other hub's: of the `source` that is read from it, or of the
   * `sink` that does not take what it is given. A reader here that takes nothing has longer.
   * Rejects on anything but the whole body.
   */
  pipe(
    source: IncomingMessage,
    sink: Writable,
    length: number,
    other: "source" | "sink",
    /** The first pieces after `HEAD_BYTES` go one at a time, `HEAD_STEP_MS` apart. */
    slowStart = false,
  ) {
    return new Promise<void>((resolve, reject) => {
      let got = 0;
      let over = false;
      let ended = false;
      /** Pieces read and not yet written. */
      let waiting = 0;
      let slow = slowStart ? HEAD_STEPS : 0;
      let timer: unknown = null;
      const disarm = () => {
        if (timer !== null) this.timers.clearTimeout(timer);
        timer = null;
      };
      const arm = (ms = SILENCE_MS) => {
        disarm();
        timer = this.timers.setTimeout(() => stop(new Error("silent")), ms);
      };
      const data = (chunk: Buffer) => {
        got += chunk.length;
        if (got > length) {
          stop(new Error("length"));
          return;
        }
        if (other === "source") {
          arm();
          if (sink.write(chunk)) return;
          source.pause();
          arm(READER_MS);
          return;
        }
        // A failed write destroys the socket with an answer that waits in it unread. So each
        // piece goes out only after what has arrived was read: an answer stops the sending.
        source.pause();
        waiting += 1;
        const write = () => {
          waiting -= 1;
          if (over) return;
          if (!sink.write(chunk)) arm();
          else if (ended) end();
          else source.resume();
        };
        if (slow > 0 && got > HEAD_BYTES) {
          slow -= 1;
          this.timers.setTimeout(write, HEAD_STEP_MS);
        } else setImmediate(write);
      };
      const drain = () => {
        if (other === "source") arm();
        else disarm();
        if (ended) end();
        else source.resume();
      };
      const end = () => {
        // A paused body can still end: its last piece is on its way out.
        ended = true;
        if (waiting === 0) stop(got === length && source.complete ? null : new Error("length"));
      };
      const broke = () => stop(new Error("broken"));
      const stop = (error: Error | null) => {
        over = true;
        disarm();
        unwatch();
        source.off("data", data).off("end", end).off("aborted", broke).off("close", closed);
        sink.off("drain", drain).off("close", broke).off("response", broke);
        if (error) reject(error);
        else resolve();
      };
      // `close` follows `end`; without an `end` before it the body was cut.
      const closed = () => {
        if (!source.readableEnded) broke();
      };
      const unwatch = this.onEnd(broke);
      if (this.over || source.destroyed || sink.destroyed) {
        broke();
        return;
      }
      source.on("error", broke);
      sink.on("error", broke);
      source.on("end", end).on("aborted", broke).on("close", closed);
      // `response`: the other hub answered, so it wants no more of the body.
      sink.on("drain", drain).on("close", broke).on("response", broke);
      if (other === "source") arm();
      source.on("data", data);
    });
  }
}

/** The whole answer; `run` ends it, when what is left of the core's body is dealt with. */
function answer(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  response.write(text);
}

/** At most `limit` at once; the next `QUEUE_MAX` wait in order. */
class Slots {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  get busy(): number {
    return this.active;
  }

  get waiting(): number {
    return this.queue.length;
  }

  /** The release, once a slot is free; null: too many wait already. */
  async take(transfer: Transfer): Promise<(() => void) | null> {
    if (transfer.over) throw new Error("over");
    if (this.active >= this.limit) {
      if (this.queue.length >= QUEUE_MAX) return null;
      let turn: () => void = () => {};
      try {
        // No time limit: waiting for a slot is no silence.
        await transfer.within<void>(null, (done) => {
          turn = () => done();
          this.queue.push(turn);
        });
      } catch (error) {
        const at = this.queue.indexOf(turn);
        if (at >= 0) this.queue.splice(at, 1);
        // Its turn came as it ended: the slot goes on.
        else this.release();
        throw error;
      }
    } else this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }

  private release(): void {
    const next = this.queue.shift();
    // The slot passes to the next one as it is.
    if (next) next();
    else this.active -= 1;
  }
}

export function createBytes(link: RemoteLink, options: BytesOptions = {}): Bytes {
  const timers = options.timers ?? SYSTEM_TIMERS;
  const tickets = new Map<string, { args: Args; timer: unknown }>();
  const transfers = new Set<Transfer>();
  const slots = { upload: new Slots(UPLOAD_SLOTS), download: new Slots(DOWNLOAD_SLOTS) };
  let server: Server | null = null;
  let listening: Promise<number> | null = null;
  let port = 0;
  let idle: unknown = null;
  let stopped = false;

  const close = (): void => {
    if (idle !== null) timers.clearTimeout(idle);
    idle = null;
    server?.close();
    server?.closeAllConnections();
    server = null;
    listening = null;
  };

  /** Arms the listener's end when there is nothing it waits for. */
  const rest = (): void => {
    if (idle !== null) timers.clearTimeout(idle);
    idle = null;
    if (stopped || tickets.size > 0 || transfers.size > 0) return;
    idle = timers.setTimeout(() => {
      idle = null;
      if (tickets.size === 0 && transfers.size === 0) close();
    }, LISTENER_IDLE_MS);
  };

  const drop = (ticket: string): void => {
    const held = tickets.get(ticket);
    if (held) timers.clearTimeout(held.timer);
    tickets.delete(ticket);
  };

  /** The ticket's transfer, once: every stored ticket is compared in the same time. */
  const redeem = (given: unknown): Args | null => {
    if (typeof given !== "string") return null;
    const bytes = Buffer.from(given);
    let found: string | null = null;
    for (const ticket of tickets.keys()) {
      const stored = Buffer.from(ticket);
      if (stored.length === bytes.length && timingSafeEqual(stored, bytes)) found = ticket;
    }
    if (found === null) return null;
    const args = tickets.get(found)?.args ?? null;
    drop(found);
    return args;
  };

  /** A request to the other hub; `sent` from the moment the connection stands. */
  const call = async (
    transfer: Transfer,
    args: Args,
    method: "GET" | "POST",
    headers: Record<string, string | number>,
  ) => {
    let auth: Awaited<ReturnType<RemoteLink["streamAuth"]>>;
    try {
      auth = await transfer.within(SILENCE_MS, (done, failed) => {
        link.streamAuth().then(done, failed);
      });
    } catch {
      transfer.fail(ErrorCodes.machineUnreachable);
      return null;
    }
    // Joined as text: a road through other hubs has a path of its own before the API's.
    const url = new URL(`${auth.origin}${pathThere(args)}`);
    const secure = url.protocol === "https:";
    if (!secure && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) {
      transfer.fail(ErrorCodes.channelFailed);
      return null;
    }
    const upstream = (secure ? httpsRequest : httpRequest)(url, {
      method,
      agent: false,
      headers: {
        ...headers,
        ...auth.headers,
        authorization: `Bearer ${auth.token}`,
        "accept-encoding": "identity",
      },
    });
    transfer.attach(upstream);
    // Listened for at once: an answer may come while the body is still going out.
    const response = new Promise<IncomingMessage | null>((resolve) => {
      upstream.once("response", resolve);
      upstream.once("close", () => resolve(null));
    });
    try {
      await transfer.within<void>(SILENCE_MS, (done, failed) => {
        upstream.once("error", failed);
        upstream.once("socket", (socket) => {
          socket.once(secure ? "secureConnect" : "connect", () => done());
        });
      });
    } catch {
      transfer.fail(ErrorCodes.machineUnreachable);
      return null;
    }
    transfer.sent = true;
    return { upstream, response, token: auth.token };
  };

  /** The answer within `ms`; null when the connection ended without one. */
  const answerThere = (
    transfer: Transfer,
    response: Promise<IncomingMessage | null>,
    ms: number,
  ): Promise<IncomingMessage | null> =>
    transfer
      .within<IncomingMessage | null>(ms, (done) => void response.then(done))
      .catch(() => null);

  /** The code of an answer that is not the file; read within limits and never kept. */
  const codeThere = async (transfer: Transfer, response: IncomingMessage): Promise<string> => {
    const text = await readSmall(transfer, response, MAX_ERROR_BYTES).catch(() => "");
    let code: unknown;
    try {
      code = (JSON.parse(text) as { error?: { code?: unknown } }).error?.code;
    } catch {
      code = undefined;
    }
    // A gateway on the road: the way broke, not the file.
    if (typeof code === "string" && code.startsWith("gateway_")) {
      return ErrorCodes.transferInterrupted;
    }
    return typeof code === "string" && CODES_THERE.has(code) ? code : ErrorCodes.channelFailed;
  };

  /** Whether a 401 or 403 is a gateway's own; the body is read either way. */
  const gateRefused = async (transfer: Transfer, response: IncomingMessage): Promise<boolean> => {
    const text = await readSmall(transfer, response, MAX_ERROR_BYTES).catch(() => "");
    try {
      return refusedByGateway({ status: response.statusCode ?? 0, body: JSON.parse(text) });
    } catch {
      return false;
    }
  };

  const readSmall = (transfer: Transfer, response: IncomingMessage, max: number) =>
    transfer.within<string>(SILENCE_MS, (done, failed) => {
      const pieces: Buffer[] = [];
      let size = 0;
      response.on("data", (piece: Buffer) => {
        size += piece.length;
        if (size > max) failed();
        else pieces.push(piece);
      });
      response.once("end", () => done(Buffer.concat(pieces).toString("utf8")));
      response.once("error", failed);
      response.once("aborted", failed);
    });

  const download = async (transfer: Transfer, args: Args): Promise<void> => {
    for (let attempt = 0; ; attempt += 1) {
      const made = await call(transfer, args, "GET", {});
      if (made === null) return;
      made.upstream.end();
      const there = await answerThere(transfer, made.response, SILENCE_MS);
      if (there === null) return transfer.fail(ErrorCodes.transferInterrupted);
      there.on("error", () => {});
      if (there.statusCode === 401 || there.statusCode === 403) {
        // FB-116: a gateway's refusal is about its token, not about ours.
        if (await gateRefused(transfer, there)) await link.renewGate();
        else if (there.statusCode === 401) link.forgetToken(made.token);
        else return transfer.fail(ErrorCodes.channelFailed);
        made.upstream.destroy();
        if (attempt === 0) continue;
        return transfer.fail(ErrorCodes.transferInterrupted);
      }
      if (there.statusCode !== 200) return transfer.fail(await codeThere(transfer, there));
      const encoding = there.headers["content-encoding"];
      const declared = there.headers["content-length"] ?? "";
      const length = Number(declared);
      if (
        (encoding !== undefined && encoding !== "identity") ||
        !/^\d{1,15}$/.test(declared) ||
        !Number.isSafeInteger(length)
      ) {
        return transfer.fail(ErrorCodes.channelFailed);
      }
      const changed = there.headers[CHANGED_HEADER];
      const { response } = transfer;
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": length,
        ...(changed === undefined ? {} : { [CHANGED_HEADER]: changed === "1" ? "1" : "0" }),
        connection: "close",
      });
      response.flushHeaders();
      try {
        await transfer.pipe(there, response, length, "source");
        // Over only when the last piece has left: the listener may close after that.
        await transfer.within<void>(READER_MS, (done) => response.end(() => done()));
      } catch {
        return transfer.fail(ErrorCodes.transferInterrupted);
      }
      return;
    }
  };

  /** Sends the body there once: what is gone cannot be sent again, not even after a 401. */
  const upload = async (
    transfer: Transfer,
    args: Extract<Args, { kind: "upload" }>,
    request: IncomingMessage,
  ): Promise<void> => {
    if (request.headers["content-length"] !== String(args.length)) {
      return transfer.fail(ErrorCodes.channelFailed);
    }
    const made = await call(transfer, args, "POST", {
      "content-type": "application/octet-stream",
      "content-length": args.length,
      [UPLOAD_NAME_HEADER]: encodeURIComponent(args.name.toWellFormed()),
    });
    if (made === null) return;
    const sending = transfer
      .pipe(request, made.upstream, args.length, "sink", args.length > UPLOAD_LIMITS.fileBytes)
      .then(
        () => {
          made.upstream.end();
          return "sent";
        },
        (error: Error) => error.message,
      );
    // The other hub may refuse the file before it took all of it.
    const first = await Promise.race([sending, made.response.then(() => "answered")]);
    if (first === "silent" || first === "length") {
      return transfer.fail(ErrorCodes.transferInterrupted);
    }
    // Also after a broken write: its refusal may still be on the way.
    const there = await answerThere(transfer, made.response, ANSWER_MS);
    if (there === null) return transfer.fail(ErrorCodes.transferInterrupted);
    transfer.answered = true;
    there.on("error", () => {});
    if (there.statusCode === 401 || there.statusCode === 403) {
      if (await gateRefused(transfer, there)) void link.renewGate();
      else if (there.statusCode === 401) link.forgetToken(made.token);
      else return transfer.fail(ErrorCodes.channelFailed);
      return transfer.fail(ErrorCodes.transferInterrupted);
    }
    // It waited too long for the body: the link, not the file.
    if (there.statusCode === 408) return transfer.fail(ErrorCodes.transferInterrupted);
    if (there.statusCode !== 201) return transfer.fail(await codeThere(transfer, there));
    let stored: Upload | null = null;
    try {
      stored = tolerantParse(
        Upload,
        JSON.parse(await readSmall(transfer, there, MAX_UPLOAD_ANSWER_BYTES)),
      );
    } catch {
      stored = null;
    }
    if (stored === null) return transfer.fail(ErrorCodes.channelFailed);
    answer(transfer.response, 200, shiftTimes(stored, link.clockOffsetMs));
  };

  const run = async (
    args: Args,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    const transfer = new Transfer(response, timers);
    transfers.add(transfer);
    rest();
    let release: (() => void) | null = null;
    try {
      release = await (args.kind === "upload" ? slots.upload : slots.download).take(transfer);
      if (release === null) return transfer.fail(ErrorCodes.rateLimited);
      if (args.kind === "upload") await upload(transfer, args, request);
      else await download(transfer, args);
    } catch {
      transfer.fail(transfer.sent ? ErrorCodes.transferInterrupted : ErrorCodes.machineUnreachable);
    } finally {
      transfer.end();
      if (release && args.kind === "upload" && transfer.sent && !transfer.answered) {
        timers.setTimeout(release, RELEASE_MS);
      } else release?.();
      transfers.delete(transfer);
      rest();
      // The core reads the answer before the connection closes under its writes.
      if (args.kind === "upload") await discardBody(request, { timers });
      response.end();
    }
  };

  const handle = (request: IncomingMessage, response: ServerResponse): void => {
    const unknown = (): void => {
      request.socket.destroy();
    };
    if (request.headers.host !== `127.0.0.1:${port}` || request.headers.origin !== undefined) {
      unknown();
      return;
    }
    const args = redeem(request.headers[BYTES_TICKET_HEADER]);
    if (args === null) {
      unknown();
      return;
    }
    if (request.method !== (args.kind === "upload" ? "POST" : "GET") || request.url !== "/") {
      rest();
      unknown();
      return;
    }
    request.on("error", () => {});
    response.on("error", () => {});
    void run(args, request, response);
  };

  const listen = (): Promise<number> => {
    listening ??= new Promise<number>((resolve, reject) => {
      const made = createServer({ maxHeaderSize: 8192 }, handle);
      // A phone sends 200 MiB for longer than Node's 5 minutes; silence is what ends it here.
      made.requestTimeout = 0;
      made.headersTimeout = 10_000;
      made.keepAliveTimeout = 1000;
      made.maxConnections = MAX_TICKETS;
      made.on("upgrade", (_request, socket) => socket.destroy());
      made.on("connect", (_request, socket) => socket.destroy());
      made.on("clientError", (_error, socket) => socket.destroy());
      made.once("error", (error) => {
        listening = null;
        reject(error);
      });
      made.listen({ host: "127.0.0.1", port: 0 }, () => {
        if (stopped) {
          made.close();
          reject(notSent());
          return;
        }
        const address = made.address();
        port = typeof address === "object" && address !== null ? address.port : 0;
        server = made;
        resolve(port);
      });
      made.unref();
    });
    return listening;
  };

  /** Nothing waits for a computer that is gone. */
  const unlisten = link.onStatus((status) => {
    if (status.link === "online" || status.link === "connecting") return;
    for (const transfer of [...transfers]) transfer.lost();
  });

  return {
    async open(args) {
      if (stopped) throw notSent();
      assertFilesThere(link);
      if (tickets.size >= MAX_TICKETS) {
        throw refusal(429, ErrorCodes.rateLimited, "Too many files at once; try again later.");
      }
      const ticket = randomBytes(32).toString("base64url");
      tickets.set(ticket, {
        args,
        timer: timers.setTimeout(() => {
          tickets.delete(ticket);
          rest();
        }, TICKET_MS),
      });
      rest();
      try {
        return { port: await listen(), ticket };
      } catch (error) {
        drop(ticket);
        rest();
        throw error;
      }
    },
    stop() {
      stopped = true;
      unlisten();
      for (const ticket of [...tickets.keys()]) drop(ticket);
      for (const transfer of [...transfers]) transfer.lost();
      close();
    },
  };
}
