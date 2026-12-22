/**
 * Files of another computer's sessions (FB-83 R6, AD-124). The core asks the machine's plugin
 * for a one-time address on this computer (`bytes.open`) and pipes the file through it; nothing
 * of it is kept here, on the disk or in the store.
 *
 * Nothing of the other computer's description of a file is trusted: the type and the name are
 * decided here, a thumbnail must look like an image, and the route sets every header itself.
 * A log line holds the kind, the size, the time and a code; never a name, path or title.
 */
import { type ClientRequest, request as httpRequest, type IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { type Artifact, ErrorCodes, Upload } from "@agent-hub/contract";
import { BYTES_TICKET_HEADER, type OpArgs, type OpValue } from "@agent-hub/contract/provider/v2";
import { ApiError } from "../api/errors.ts";
import type { Logger } from "../log.ts";
import { type MimeInfo, mimeOf } from "./artifacts.ts";
import { SNIFF_BYTES, safeName, sniff } from "./upload-files.ts";

/** A thumbnail above this is not asked for in full. */
const THUMBNAIL_BYTES = 50 * 1024 * 1024;
const MAX_ANSWER_BYTES = 64 * 1024;
/** A browser that sends nothing for this long ends its upload, as for a local one. */
const IDLE_MS = 2 * 60_000;
const MEDIA_TYPE = /^[\w.+-]{1,60}\/[\w.+-]{1,60}$/;

type FarOp = "bytes.open" | "artifacts.list" | "upload.remove";

/** The codes the plugin answers with, and what each is here. */
const FAILURES: Readonly<Record<string, readonly [status: number, message: string]>> = {
  [ErrorCodes.machineUnreachable]: [502, "The other computer cannot be reached."],
  [ErrorCodes.transferInterrupted]: [502, "The link broke while the file was on its way."],
  [ErrorCodes.channelFailed]: [502, "The other computer did not answer as it should."],
  [ErrorCodes.machineOutdated]: [409, "The hub on that computer has to be updated."],
  [ErrorCodes.rateLimited]: [429, "Too many files at once; try again later."],
  [ErrorCodes.sessionNotFound]: [404, "Unknown session."],
  [ErrorCodes.artifactNotFound]: [404, "Unknown artifact."],
  [ErrorCodes.artifactMissing]: [404, "The shared file is gone."],
  [ErrorCodes.fileNotFound]: [404, "No such file."],
  [ErrorCodes.artifactTooLarge]: [413, "The file is larger than the hub serves."],
  [ErrorCodes.uploadNotFound]: [404, "Unknown upload."],
  [ErrorCodes.uploadExpired]: [409, "The upload has expired."],
  [ErrorCodes.uploadBoundElsewhere]: [409, "The upload belongs to another session."],
  [ErrorCodes.uploadTooLarge]: [413, "The file is larger than the hub accepts."],
  [ErrorCodes.uploadQuota]: [507, "The hub has no room for this file."],
  [ErrorCodes.lengthRequired]: [411, "The upload needs a Content-Length."],
};

function failure(code: unknown): ApiError {
  const known = typeof code === "string" && Object.hasOwn(FAILURES, code);
  const name = known ? (code as string) : ErrorCodes.channelFailed;
  const [status, message] = FAILURES[name] as readonly [number, string];
  return new ApiError(status, name, message);
}

/** A machine, and the session of it (the id as this hub writes it) when the call names one. */
export interface FarOwner {
  machine: string;
  sessionId: string | null;
}

/** A file on its way, as `serveFile` takes it; `bytes` breaks when the file is cut. */
export interface FarFile {
  bytes: Readable;
  size: number;
  name: string;
  mime: MimeInfo;
  changed?: boolean;
}

/** A machine, or a session of it: the gateway's target. */
type Target = { provider: string } | { provider: string; sessionId: string };

export interface MachineFilesOptions {
  gateway: {
    call<O extends FarOp>(target: Target, op: O, args: OpArgs<O>): Promise<OpValue<O>>;
  };
  /** `Owners`: the machine of a session or project, null for this computer's own. */
  ownerOfSession: (sessionId: string) => string | null;
  ownerOfProject: (projectId: string) => string | null;
  /** The project this hub has the session in, or null. */
  projectOfSession: (sessionId: string) => string | null;
  /** This hub's `artifactMaxBytes`: the other computer's limit may be higher. */
  maxBytes: number;
  log: Logger;
  idleMs?: number;
}

/** The last part of a path of either kind of computer. */
function lastPart(path: string): string {
  return path.split(/[\\/]+/).findLast((part) => part !== "") ?? "";
}

/** The first bytes of a body, and the body again from its start. */
async function peek(source: IncomingMessage): Promise<{ head: Buffer; body: Readable }> {
  const pieces = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const first: Buffer[] = [];
  let size = 0;
  while (size < SNIFF_BYTES) {
    const next = await pieces.next();
    if (next.done) break;
    first.push(next.value);
    size += next.value.length;
  }
  const head = Buffer.concat(first);
  const rest = async function* () {
    yield head;
    for (;;) {
      const next = await pieces.next();
      if (next.done) break;
      yield next.value;
    }
    if (!source.complete) throw new Error("cut");
  };
  const body = Readable.from(rest(), { objectMode: false });
  body.once("close", () => source.destroy());
  return { head, body };
}

export class MachineFiles {
  private readonly options: MachineFilesOptions;

  constructor(options: MachineFilesOptions) {
    this.options = options;
  }

  /**
   * The computer that has what the query of a file route names; null: this one. The session
   * decides when both are named.
   */
  owner(named: { sessionId?: unknown; projectId?: unknown }): FarOwner | null {
    if (typeof named.sessionId === "string" && named.sessionId !== "") {
      const machine = this.options.ownerOfSession(named.sessionId);
      return machine === null ? null : { machine, sessionId: named.sessionId };
    }
    if (typeof named.projectId !== "string") return null;
    const machine = this.options.ownerOfProject(named.projectId);
    return machine === null ? null : { machine, sessionId: null };
  }

  private call<O extends FarOp>(owner: FarOwner, op: O, args: OpArgs<O>): Promise<OpValue<O>> {
    const target: Target =
      owner.sessionId === null
        ? { provider: owner.machine }
        : { provider: owner.machine, sessionId: owner.sessionId };
    return this.options.gateway.call(target, op, args);
  }

  /** The files shared in a session there, in this hub's ids and with its own media types. */
  async artifacts(owner: FarOwner): Promise<Artifact[]> {
    const sessionId = owner.sessionId as string;
    const { items } = await this.call(owner, "artifacts.list", { sessionId });
    const projectId = this.options.projectOfSession(sessionId);
    return items.map((item) => ({
      ...item,
      sessionId,
      projectId: projectId ?? item.projectId,
      mime: mimeOf(lastPart(item.relativePath) || lastPart(item.path)).mime,
    }));
  }

  /** A shared file, only one that is listed for this session: there its id alone would do. */
  async artifact(owner: FarOwner, artifactId: string, signal: AbortSignal): Promise<FarFile> {
    const found = (await this.artifacts(owner)).find((item) => item.artifactId === artifactId);
    if (found === undefined) throw failure(ErrorCodes.artifactNotFound);
    return this.named(
      owner,
      { kind: "artifact", sessionId: owner.sessionId as string, artifactId: found.artifactId },
      lastPart(found.relativePath) || lastPart(found.path),
      signal,
    );
  }

  /** A file the conversation names; only the other computer reads the path. */
  async file(owner: FarOwner, path: string, signal: AbortSignal): Promise<FarFile> {
    return this.named(
      owner,
      { kind: "file", sessionId: owner.sessionId as string, path },
      lastPart(path),
      signal,
    );
  }

  private async named(
    owner: FarOwner,
    args: OpArgs<"bytes.open">,
    name: string,
    signal: AbortSignal,
  ): Promise<FarFile> {
    const found = await this.download(owner, args, this.options.maxBytes, signal);
    if (found === null) throw failure(ErrorCodes.artifactTooLarge);
    const safe = safeName(name);
    return {
      bytes: found.response,
      size: found.size,
      name: safe,
      mime: mimeOf(safe),
      ...(found.changed === undefined ? {} : { changed: found.changed }),
    };
  }

  /** The thumbnail of an upload there: only what begins as an image. */
  async thumbnail(owner: FarOwner, uploadId: string, signal: AbortSignal): Promise<FarFile> {
    const args: OpArgs<"bytes.open"> = {
      kind: "uploadContent",
      uploadId,
      ...(owner.sessionId === null ? {} : { sessionId: owner.sessionId }),
    };
    const found = await this.download(owner, args, THUMBNAIL_BYTES, signal);
    if (found === null) throw failure(ErrorCodes.uploadNotFound);
    let peeked: { head: Buffer; body: Readable };
    try {
      peeked = await peek(found.response);
    } catch {
      found.response.destroy();
      throw failure(ErrorCodes.transferInterrupted);
    }
    const sniffed = sniff(peeked.head.subarray(0, SNIFF_BYTES), found.size > SNIFF_BYTES);
    if (sniffed.kind !== "image") {
      peeked.body.destroy();
      found.response.destroy();
      throw failure(ErrorCodes.uploadNotFound);
    }
    return {
      bytes: peeked.body,
      size: found.size,
      name: safeName("image", sniffed),
      mime: { mime: sniffed.mime, contentType: sniffed.mime, inline: true },
    };
  }

  /**
   * A file for a session or a launch there: the browser's body piped on as it comes. Nothing
   * of it is stored or counted here; the other hub decides its kind, limits and lifetime.
   */
  async upload(
    owner: FarOwner,
    file: { name: string; length: number },
    body: AsyncIterable<Buffer>,
    signal: AbortSignal,
  ): Promise<Upload> {
    const since = Date.now();
    const address = await this.call(owner, "bytes.open", {
      kind: "upload",
      name: file.name,
      length: file.length,
      ...(owner.sessionId === null ? {} : { sessionId: owner.sessionId }),
    });
    const request = httpRequest({
      host: "127.0.0.1",
      port: address.port,
      method: "POST",
      path: "/",
      agent: false,
      headers: { [BYTES_TICKET_HEADER]: address.ticket, "content-length": file.length },
      signal,
    });
    try {
      const answer = await send(request, body, file.length, this.options.idleMs ?? IDLE_MS);
      answer.on("error", () => {});
      if (answer.statusCode !== 200) throw failure(await codeOf(answer));
      const stored = Upload.safeParse(await jsonOf(answer));
      // What it says it stored must be what was sent.
      if (!stored.success || stored.data.bytes !== file.length) {
        throw failure(ErrorCodes.channelFailed);
      }
      this.logged("upload", file.length, since, "ok");
      const { mime, name } = stored.data;
      return {
        ...stored.data,
        name: safeName(name),
        mime: MEDIA_TYPE.test(mime) ? mime : "application/octet-stream",
        sessionId: owner.sessionId,
      };
    } catch (error) {
      this.logged("upload", file.length, since, error instanceof ApiError ? error.code : "cut");
      throw error;
    } finally {
      request.destroy();
    }
  }

  /** Drops a file this hub uploaded there and did not send. */
  async remove(owner: FarOwner, uploadId: string): Promise<void> {
    await this.call(owner, "upload.remove", {
      uploadId,
      ...(owner.sessionId === null ? {} : { sessionId: owner.sessionId }),
    });
  }

  private logged(kind: string, size: number, since: number, code: string): void {
    this.options.log.info("machine_transfer", {
      kind,
      bytes: size,
      durationMs: Date.now() - since,
      code,
    });
  }

  /** The other computer's file as it comes; null when it is larger than `limit`. */
  private async download(
    owner: FarOwner,
    args: OpArgs<"bytes.open">,
    limit: number,
    signal: AbortSignal,
  ): Promise<{ response: IncomingMessage; size: number; changed?: boolean } | null> {
    const since = Date.now();
    // The one-time address is always this computer's, whatever a plugin says.
    const address = await this.call(owner, "bytes.open", args);
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = httpRequest({
        host: "127.0.0.1",
        port: address.port,
        method: "GET",
        path: "/",
        agent: false,
        headers: { [BYTES_TICKET_HEADER]: address.ticket },
        signal,
      });
      request.once("response", resolve);
      request.on("error", () => reject(failure(ErrorCodes.transferInterrupted)));
      request.end();
    });
    response.on("error", () => {});
    if (response.statusCode !== 200) {
      const error = failure(await codeOf(response));
      this.logged(args.kind, 0, since, error.code);
      throw error;
    }
    const size = Number(response.headers["content-length"] ?? Number.NaN);
    if (!Number.isSafeInteger(size) || size < 0) {
      response.destroy();
      throw failure(ErrorCodes.channelFailed);
    }
    if (size > limit) {
      response.destroy();
      this.logged(args.kind, size, since, "too_large");
      return null;
    }
    response.once("close", () => {
      this.logged(args.kind, size, since, response.complete ? "ok" : "cut");
    });
    const changed = response.headers["x-agent-hub-changed"];
    return { response, size, ...(changed === undefined ? {} : { changed: changed === "1" }) };
  }
}

/** The code of the plugin's refusal. */
async function codeOf(response: IncomingMessage): Promise<unknown> {
  const pieces: Buffer[] = [];
  let size = 0;
  try {
    for await (const piece of response as AsyncIterable<Buffer>) {
      size += piece.length;
      if (size > MAX_ANSWER_BYTES) return undefined;
      pieces.push(piece);
    }
    return (JSON.parse(Buffer.concat(pieces).toString("utf8")) as { code?: unknown }).code;
  } catch {
    return ErrorCodes.transferInterrupted;
  }
}

/** The JSON of a short answer; undefined when it is none. */
async function jsonOf(response: IncomingMessage): Promise<unknown> {
  const pieces: Buffer[] = [];
  let size = 0;
  try {
    for await (const piece of response as AsyncIterable<Buffer>) {
      size += piece.length;
      if (size > MAX_ANSWER_BYTES) return undefined;
      pieces.push(piece);
    }
    return JSON.parse(Buffer.concat(pieces).toString("utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Pipes `body` into the request and gives the plugin's answer, which may come before the body
 * ends. The silence that counts here is the browser's: while the plugin does not take the next
 * piece (it waits for a slot, or the line is slow) no time runs.
 */
async function send(
  request: ClientRequest,
  body: AsyncIterable<Buffer>,
  length: number,
  idleMs: number,
): Promise<IncomingMessage> {
  let answer: IncomingMessage | Error | null = null;
  // One waiter at a time: a promise that waited for the answer through the whole body would
  // keep every piece alive.
  let wake: () => void = () => {};
  const settled = (value: IncomingMessage | Error) => {
    answer ??= value;
    wake();
  };
  request.on("response", settled);
  request.on("error", (error) => settled(error));
  request.on("close", () => settled(new Error("closed")));
  request.on("drain", () => wake());
  const pieces = body[Symbol.asyncIterator]();
  let sent = 0;
  while (answer === null) {
    let next: IteratorResult<Buffer> | undefined;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new ApiError(408, ErrorCodes.badRequest, "The upload stalled."));
      }, idleMs);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
      pieces.next().then(
        (value) => {
          next = value;
          wake();
        },
        () => {
          clearTimeout(timer);
          reject(new ApiError(400, ErrorCodes.badRequest, "Invalid upload."));
        },
      );
    });
    if (next === undefined) break;
    if (next.done) {
      if (sent !== length) throw new ApiError(400, ErrorCodes.badRequest, "Invalid upload.");
      request.end();
      break;
    }
    sent += next.value.length;
    if (sent > length) throw new ApiError(400, ErrorCodes.badRequest, "Invalid upload.");
    if (!request.write(next.value) && answer === null) {
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  }
  if (answer === null) {
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }
  const got = answer as IncomingMessage | Error | null;
  if (got === null || got instanceof Error) throw failure(ErrorCodes.transferInterrupted);
  return got;
}
