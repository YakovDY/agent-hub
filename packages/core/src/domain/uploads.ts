/**
 * FB-62 upload store (D1-D5, D8): streams one file to `<home>/uploads/<sessionId | staged>/`,
 * keeps its metadata row, serves images back for thumbnails and sweeps expired files.
 *
 * Folders are 0700 and files 0600, never executable. A file is written as
 * `<ulid>-<safe name>.part` and renamed once complete; a failed or aborted upload leaves nothing.
 * Logs carry ids, kind, byte counts and the outcome, never a name or content (AD-18).
 */

import { createHash } from "node:crypto";
import { constants, mkdirSync, realpathSync, statfsSync } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  type open,
  readdir,
  realpath,
  rename,
  rmdir,
  stat,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { toTime, UPLOAD_LIMITS, type Upload, type UploadKind } from "@agent-hub/contract";
import { fileGuard } from "@agent-hub/platform/fs";
import { ulid } from "ulid";
import type { Logger } from "../log.ts";
import type { Db } from "../store/db.ts";
import {
  bindUploadSession,
  deletedUploadIds,
  getUpload,
  insertUpload,
  liveUploadBytes,
  liveUploads,
  markUploadDeleted,
  markUploadSent,
  type UploadRow,
  unbindUploadSession,
} from "../store/uploads.ts";
import type { ServedFile } from "./artifacts.ts";
import { isUnder } from "./membership.ts";
import { SNIFF_BYTES, safeName, sniff } from "./upload-files.ts";

export type UploadErrorCode =
  | "bad_request"
  | "session_not_found"
  | "length_required"
  | "upload_too_large"
  | "upload_quota"
  | "upload_not_found"
  | "upload_expired"
  | "upload_bound_elsewhere"
  | "upload_sent"
  | "too_many_in_flight"
  | "unsafe_folder"
  | "idle_timeout";

/** A refusal the routes turn into the contract's error. */
export class UploadError extends Error {
  readonly code: UploadErrorCode;
  constructor(code: UploadErrorCode) {
    super(code);
    this.name = "UploadError";
    this.code = code;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_ID = /^([0-9A-HJKMNP-TV-Z]{26})-/;
const STAGED = "staged";
/** Folder name of a session that has no UUID id (a plugin's `provider:id`): `p-` + a hash. */
const HASHED_FOLDER = /^p-[0-9a-f]{32}$/;

/**
 * The folder name of a session under the uploads root. A UUID is its own name (unchanged); any
 * other id (FB-49 P12: `reference:s1`, with a colon a Windows file name does not allow) is a
 * hash, so no character of the id ever reaches the file system. Null: not a usable id.
 */
export function uploadFolderOf(sessionId: string): string | null {
  if (UUID.test(sessionId)) return sessionId;
  if (sessionId.length === 0 || sessionId.length > 400 || sessionId.includes("\0")) return null;
  return `p-${createHash("sha256").update(sessionId, "utf8").digest("hex").slice(0, 32)}`;
}
const HOUR = 3_600_000;
export const SWEEP_INTERVAL_MS = 10 * 60_000;
/** A partial file untouched for this long is a leftover of an upload that died. */
const STALE_PART_MS = HOUR;
/**
 * Partial files are `.part-<ulid>-<name>`: a stored file's name starts with its ULID, so a
 * finished file can never look partial, whatever extension its name ends in.
 */
const PART_PREFIX = ".part-";
/** A session folder younger than this is never removed (a bind or launch may be about to fill it). */
const FOLDER_GRACE_MS = 15 * 60_000;
/** No bytes for this long ends an upload; one that keeps sending is never cut. */
const IDLE_MS = 2 * 60_000;

export interface UploadServiceOptions {
  db: Db;
  log: Logger;
  /** `<home>/uploads`; created (0700) when missing. */
  root: string;
  now?: () => number;
  /** Lifetime of a file (default 12 h). */
  ttlMs?: number;
  /** Quota of the folder (default `UPLOAD_LIMITS.totalBytes`). */
  maxTotalBytes?: number;
  /** Refuse when free space after the write would fall under this (default 5 GB). */
  freeDiskFloorBytes?: number;
  /** Free bytes on the volume of `path` (default `statfs`). */
  freeBytes?: (path: string) => number;
  /** True for a session the hub knows (an upload may bind to nothing else). */
  sessionExists: (sessionId: string) => boolean;
  /** How long a body may send nothing before the upload is dropped (default 2 min). */
  idleMs?: number;
  /** True while the session's folder must stay (a live host's `additionalDirectories` points there). */
  isLive: (sessionId: string) => boolean;
}

export interface ReceiveInput {
  deviceId: string;
  /** The original name, decoded; only its safe form is kept. */
  name: string;
  /** The declared `Content-Length`; `null` when the request had none. */
  length: number | null;
  /** The session to bind to (the core's id); `null` stages the file. */
  sessionId: string | null;
  body: AsyncIterable<Buffer>;
  /** Ends the request (destroys the socket); called when the body stalls. */
  abort?: () => void;
}

export interface SweepResult {
  expired: number;
  partsRemoved: number;
  orphansRemoved: number;
  foldersRemoved: number;
}

function defaultFreeBytes(path: string): number {
  const stats = statfsSync(path);
  return Number(stats.bavail) * Number(stats.bsize);
}

function errnoOf(error: unknown): string {
  return String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");
}

async function removeFile(path: string): Promise<boolean> {
  try {
    await unlink(path);
    return true;
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return false;
    throw error;
  }
}

/** `upl_<ULID>` to the ULID that prefixes the file name. */
function ulidOf(id: string): string {
  return id.slice(4);
}

/** The per-file cap of a kind. */
export function fileCapOf(kind: UploadKind): number {
  return kind === "video" ? UPLOAD_LIMITS.videoBytes : UPLOAD_LIMITS.fileBytes;
}

export class UploadService {
  /** The realpath of the uploads folder; every file path is checked against it. */
  readonly root: string;
  private readonly db: Db;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxTotalBytes: number;
  private readonly floorBytes: number;
  private readonly freeBytes: (path: string) => number;
  private readonly sessionExists: (sessionId: string) => boolean;
  private readonly isLive: (sessionId: string) => boolean;
  private readonly idleMs: number;
  private readonly inFlight = new Map<string, number>();
  /** Upload ids a message is being prepared or sent with (one message at a time per upload). */
  private readonly reserved = new Set<string>();
  private inFlightBytes = 0;
  private timer: NodeJS.Timeout | null = null;
  private sweeping: Promise<SweepResult> | null = null;

  constructor(options: UploadServiceOptions) {
    this.db = options.db;
    this.log = options.log;
    this.now = options.now ?? Date.now;
    this.ttlMs = Math.min(
      options.ttlMs ?? UPLOAD_LIMITS.ttlHours * HOUR,
      UPLOAD_LIMITS.ttlHours * HOUR,
    );
    this.maxTotalBytes = Math.min(
      options.maxTotalBytes ?? UPLOAD_LIMITS.totalBytes,
      UPLOAD_LIMITS.totalBytes,
    );
    this.floorBytes = options.freeDiskFloorBytes ?? UPLOAD_LIMITS.freeDiskFloorBytes;
    this.freeBytes = options.freeBytes ?? defaultFreeBytes;
    this.sessionExists = options.sessionExists;
    this.isLive = options.isLive;
    this.idleMs = options.idleMs ?? IDLE_MS;
    fileGuard.secureDirSync(options.root);
    this.root = realpathSync(options.root);
    mkdirSync(join(this.root, STAGED), { recursive: true, mode: 0o700 });
  }

  /** Runs one sweep now and then every 10 minutes (`unref`: never keeps the core alive). */
  start(intervalMs = SWEEP_INTERVAL_MS): void {
    void this.sweep();
    this.timer = setInterval(() => void this.sweep(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** True once the row's lifetime is over (by the service's clock). */
  isExpired(row: UploadRow): boolean {
    return row.expiresAt <= this.now();
  }

  /** Reserves the ids for one message; any id already reserved is `upload_sent` (409). */
  reserve(ids: readonly string[]): void {
    if (ids.some((id) => this.reserved.has(id))) throw new UploadError("upload_sent");
    for (const id of ids) this.reserved.add(id);
  }

  unreserve(ids: readonly string[]): void {
    for (const id of ids) this.reserved.delete(id);
  }

  /** Hours a file is kept (the configured lifetime), for the text the agent reads. */
  get ttlHours(): number {
    return Math.round((this.ttlMs / HOUR) * 10) / 10;
  }

  /** The wire form of a row. */
  wire(row: UploadRow): Upload {
    return {
      uploadId: row.id,
      name: row.safeName,
      kind: row.kind,
      mime: row.mime,
      bytes: row.bytes,
      sessionId: row.sessionId,
      expiresAt: toTime(row.expiresAt),
    };
  }

  get(id: string): UploadRow | null {
    return getUpload(this.db, id);
  }

  /** Absolute path of a row's file (it may be gone). */
  pathOf(row: UploadRow): string {
    const folder = row.sessionId === null ? STAGED : (uploadFolderOf(row.sessionId) ?? STAGED);
    return join(this.root, folder, `${ulidOf(row.id)}-${row.safeName}`);
  }

  /** The staged name of a row: where a launch's file lay, and where a linked file keeps a name. */
  private stagedPathOf(row: UploadRow): string {
    return join(this.root, STAGED, `${ulidOf(row.id)}-${row.safeName}`);
  }

  /** Removes every name of a row's file (a linked one has two: the session's and the staged one). */
  private async removeNames(row: UploadRow): Promise<boolean> {
    const first = await removeFile(this.pathOf(row));
    const second = row.sessionId === null ? false : await removeFile(this.stagedPathOf(row));
    return first || second;
  }

  /** The folder a session's uploads live in (the host's `additionalDirectories`, S2). */
  sessionDir(sessionId: string): string {
    const folder = uploadFolderOf(sessionId);
    if (folder === null) throw new UploadError("bad_request");
    return join(this.root, folder);
  }

  /**
   * Creates (0700, a real folder only) and returns a session's uploads folder: the launcher
   * passes it to the host as `additionalDirectories` before the first upload exists.
   */
  async prepareSessionDir(sessionId: string): Promise<string> {
    this.sessionDir(sessionId);
    return this.ensureDir(uploadFolderOf(sessionId) ?? sessionId);
  }

  /** Streams one upload to disk. See the class comment; refusals are `UploadError`. */
  async receive(input: ReceiveInput): Promise<Upload> {
    const { sessionId, length } = input;
    if (sessionId !== null) {
      // A UUID may be unknown (404); any other id must be a session the hub holds (a plugin's).
      if (!this.sessionExists(sessionId)) {
        throw new UploadError(UUID.test(sessionId) ? "session_not_found" : "bad_request");
      }
    }
    if (length === null) throw new UploadError("length_required");
    if (!Number.isSafeInteger(length) || length < 0) throw new UploadError("bad_request");
    if (length > UPLOAD_LIMITS.videoBytes) throw new UploadError("upload_too_large");
    if ((this.inFlight.get(input.deviceId) ?? 0) >= UPLOAD_LIMITS.inFlightPerDevice) {
      throw new UploadError("too_many_in_flight");
    }
    if (liveUploadBytes(this.db) + this.inFlightBytes + length > this.maxTotalBytes) {
      throw new UploadError("upload_quota");
    }
    let free: number;
    try {
      free = this.freeBytes(this.root);
    } catch (error) {
      this.log.warn("upload_disk_check_failed", { code: errnoOf(error) });
      throw new UploadError("upload_quota");
    }
    if (free - this.inFlightBytes - length < this.floorBytes) throw new UploadError("upload_quota");

    this.inFlight.set(input.deviceId, (this.inFlight.get(input.deviceId) ?? 0) + 1);
    this.inFlightBytes += length;
    let partPath: string | null = null;
    try {
      return await this.stream(input, length, (path) => {
        partPath = path;
      });
    } catch (error) {
      if (partPath !== null) await removeFile(partPath).catch(() => undefined);
      if (!(error instanceof UploadError)) {
        this.log.info("upload_failed", {
          deviceId: input.deviceId,
          sessionId,
          code: errnoOf(error),
        });
      } else {
        this.log.info("upload_refused", {
          deviceId: input.deviceId,
          sessionId,
          reason: error.code,
        });
      }
      throw error;
    } finally {
      this.inFlight.set(input.deviceId, (this.inFlight.get(input.deviceId) ?? 1) - 1);
      this.inFlightBytes -= length;
    }
  }

  /** The next body chunk; a body that sends nothing for `idleMs` is destroyed and refused. */
  private nextChunk(
    iterator: AsyncIterator<Buffer>,
    abort: (() => void) | undefined,
  ): Promise<IteratorResult<Buffer>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        abort?.();
        reject(new UploadError("idle_timeout"));
      }, this.idleMs);
      iterator.next().then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  private async stream(
    input: ReceiveInput,
    length: number,
    setPart: (path: string) => void,
  ): Promise<Upload> {
    const iterator = input.body[Symbol.asyncIterator]();
    // Read the head first: the type decides the cap and the extension.
    const head: Buffer[] = [];
    let headBytes = 0;
    let ended = false;
    while (headBytes < SNIFF_BYTES) {
      const next = await this.nextChunk(iterator, input.abort);
      if (next.done) {
        ended = true;
        break;
      }
      head.push(next.value);
      headBytes += next.value.length;
    }
    const first = Buffer.concat(head);
    if (first.length > length) throw new UploadError("bad_request");
    const sniffed = sniff(first.subarray(0, SNIFF_BYTES), !ended || first.length > SNIFF_BYTES);
    const cap = fileCapOf(sniffed.kind);
    if (length > cap) throw new UploadError("upload_too_large");
    const name = safeName(input.name, sniffed, UPLOAD_LIMITS.nameBytes);

    const dir = await this.ensureDir(
      input.sessionId === null ? STAGED : (uploadFolderOf(input.sessionId) ?? STAGED),
    );
    const fileUlid = ulid(this.now());
    const id = `upl_${fileUlid}`;
    const finalPath = join(dir, `${fileUlid}-${name}`);
    const partPath = join(dir, `${PART_PREFIX}${fileUlid}-${name}`);
    const handle = await fileGuard.openConfined(
      partPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    setPart(partPath);
    let written = 0;
    try {
      const write = async (chunk: Buffer) => {
        written += chunk.length;
        if (written > length || written > cap) throw new UploadError("upload_too_large");
        await handle.writeFile(chunk);
      };
      if (first.length > 0) await write(first);
      while (!ended) {
        const next = await this.nextChunk(iterator, input.abort);
        if (next.done) break;
        await write(next.value);
      }
    } finally {
      await handle.close();
    }
    // A body shorter than declared is an aborted or broken upload.
    if (written !== length) throw new UploadError("bad_request");
    const realDir = await realpath(dir);
    if (!isUnder(realDir, this.root)) throw new UploadError("unsafe_folder");
    await rename(partPath, finalPath);
    setPart(finalPath);

    const created = this.now();
    const row: UploadRow = {
      id,
      sessionId: input.sessionId,
      deviceId: input.deviceId,
      safeName: name,
      kind: sniffed.kind,
      mime: sniffed.mime,
      bytes: written,
      createdAt: created,
      expiresAt: created + this.ttlMs,
      sentAt: null,
      messageId: null,
      deletedAt: null,
    };
    insertUpload(this.db, row);
    this.log.info("upload_stored", {
      uploadId: id,
      sessionId: input.sessionId,
      kind: row.kind,
      bytes: row.bytes,
      outcome: "stored",
    });
    return this.wire(row);
  }

  /** The 0700 folder of a session (or `staged`), refusing anything that is not a real folder here. */
  private async ensureDir(name: string): Promise<string> {
    // The uploads root may have vanished (a wiped state dir): make it again, as a real 0700 folder.
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const rootInfo = await lstat(this.root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink())
      throw new UploadError("unsafe_folder");
    const dir = join(this.root, name);
    try {
      await mkdir(dir, { mode: 0o700 });
    } catch (error) {
      if (errnoOf(error) !== "EEXIST") throw error;
    }
    const info = await lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      this.log.warn("upload_folder_unsafe", { sessionId: name });
      throw new UploadError("unsafe_folder");
    }
    if (fileGuard.hasLooseMode(info.mode)) await chmod(dir, 0o700);
    return dir;
  }

  /** Removes an upload at once (the user dropped it before sending). Idempotent once deleted. */
  async remove(id: string): Promise<void> {
    const row = this.get(id);
    if (!row) throw new UploadError("upload_not_found");
    if (row.deletedAt !== null) return;
    if (row.sentAt !== null) throw new UploadError("upload_sent");
    // A message or launch holds the id (its path may already be with an agent): not removable.
    // Holding it here also refuses a launch or message that starts while the file goes.
    this.reserve([id]);
    try {
      await this.removeNames(row);
      markUploadDeleted(this.db, id, this.now());
    } finally {
      this.unreserve([id]);
    }
    this.log.info("upload_removed", {
      uploadId: id,
      sessionId: row.sessionId,
      kind: row.kind,
      bytes: row.bytes,
      outcome: "removed",
    });
  }

  /**
   * Binds an upload to a session (AD-20): a staged one binds once and moves into the session's
   * folder; one bound to the same session is returned as is; one bound elsewhere is refused.
   */
  async bind(id: string, sessionId: string): Promise<UploadRow> {
    const folder = uploadFolderOf(sessionId);
    if (folder === null) throw new UploadError("bad_request");
    const row = this.get(id);
    if (!row || row.deletedAt !== null) throw new UploadError("upload_not_found");
    if (row.expiresAt <= this.now()) throw new UploadError("upload_expired");
    if (row.sessionId === sessionId) return row;
    if (row.sessionId !== null) throw new UploadError("upload_bound_elsewhere");
    const target = join(this.root, folder, `${ulidOf(row.id)}-${row.safeName}`);
    // The folder may vanish between creating it and the move (a sweep); retry once while the
    // source file is still there, so only a really missing file reads as expired.
    for (let attempt = 0; ; attempt += 1) {
      await this.ensureDir(folder);
      try {
        await rename(this.pathOf(row), target);
        break;
      } catch (error) {
        if (errnoOf(error) !== "ENOENT") throw error;
        const sourceThere = await stat(this.pathOf(row)).then(
          () => true,
          () => false,
        );
        if (!sourceThere || attempt >= 2) throw new UploadError("upload_expired");
      }
    }
    if (!bindUploadSession(this.db, id, sessionId)) {
      await rename(target, this.pathOf(row)).catch(() => undefined);
      throw new UploadError("upload_bound_elsewhere");
    }
    this.log.info("upload_bound", { uploadId: id, sessionId, outcome: "bound" });
    return { ...row, sessionId };
  }

  /**
   * Puts an upload that a launch bound to its new session id back to `staged/`, because that
   * launch failed and the user will retry with the same ids. A sent upload stays.
   */
  async unbind(id: string, sessionId: string): Promise<void> {
    const row = this.get(id);
    if (!row || row.sessionId !== sessionId || row.sentAt !== null || row.deletedAt !== null)
      return;
    const staged = this.stagedPathOf(row);
    const stagedThere = await stat(staged).then(
      () => true,
      () => false,
    );
    try {
      // A linked file still has its staged name (the same inode: a rename would do nothing).
      if (stagedThere) await removeFile(this.pathOf(row));
      else await rename(this.pathOf(row), staged);
    } catch (error) {
      if (errnoOf(error) !== "ENOENT") throw error;
    }
    unbindUploadSession(this.db, id, sessionId);
  }

  /**
   * FB-49 P13: binds a staged upload to the session a plugin's launch just made, WITHOUT moving
   * the staged name (the plugin already got that path): the file is hard-linked into the
   * session's folder and the row says so. One row, one inode, so the quota counts it once. Both
   * names go with the row (`removeNames`, the sweep). Throws `UploadError`, or a file error.
   */
  async bindLinked(id: string, sessionId: string): Promise<UploadRow> {
    const folder = uploadFolderOf(sessionId);
    if (folder === null) throw new UploadError("bad_request");
    const row = this.get(id);
    if (!row || row.deletedAt !== null) throw new UploadError("upload_not_found");
    if (row.sessionId === sessionId) return row;
    if (row.sessionId !== null) throw new UploadError("upload_bound_elsewhere");
    await this.ensureDir(folder);
    const target = join(this.root, folder, `${ulidOf(row.id)}-${row.safeName}`);
    try {
      await link(this.stagedPathOf(row), target);
    } catch (error) {
      if (errnoOf(error) === "ENOENT") throw new UploadError("upload_expired");
      if (errnoOf(error) !== "EEXIST") throw error;
    }
    if (!bindUploadSession(this.db, id, sessionId)) {
      await removeFile(target).catch(() => undefined);
      throw new UploadError("upload_bound_elsewhere");
    }
    this.log.info("upload_bound", { uploadId: id, sessionId, outcome: "linked" });
    return { ...row, sessionId };
  }

  /**
   * FB-49 P13: a plugin's launch took these staged uploads: link each into the new session's
   * folder and bind it, then mark them all sent with `messageId`. A link or bind that fails is
   * logged by code only and never fails the launch; the file stays usable at its staged path.
   */
  async adoptLaunched(ids: readonly string[], sessionId: string, messageId: string): Promise<void> {
    for (const id of ids) {
      try {
        await this.bindLinked(id, sessionId);
      } catch (error) {
        this.log.warn("upload_link_failed", {
          code: error instanceof UploadError ? error.code : errnoOf(error),
        });
      }
    }
    try {
      this.markSent(ids, messageId);
    } catch (error) {
      // The launch took: a store failure here must not fail it (a retry would start a second session).
      this.log.warn("upload_mark_sent_failed", { code: errnoOf(error) });
    }
  }

  /** Records the message that carried the uploads (S2); they can no longer be removed. */
  markSent(ids: readonly string[], messageId: string): void {
    const at = this.now();
    for (const id of ids) markUploadSent(this.db, id, messageId, at);
  }

  /** The per-message caps (files and bytes); the sending route calls it with the message's rows. */
  checkMessage(rows: readonly UploadRow[]): void {
    const bytes = rows.reduce((sum, row) => sum + row.bytes, 0);
    if (rows.length > UPLOAD_LIMITS.perMessageFiles || bytes > UPLOAD_LIMITS.perMessageBytes) {
      throw new UploadError("upload_too_large");
    }
  }

  /** An image's bytes for a chat thumbnail: only images, only while not expired (D8). */
  async openImage(
    id: string,
  ): Promise<Omit<ServedFile, "bytes"> & { bytes: Readable; size: number }> {
    const row = this.get(id);
    if (!row || row.deletedAt !== null || row.kind !== "image") {
      throw new UploadError("upload_not_found");
    }
    if (row.expiresAt <= this.now()) throw new UploadError("upload_expired");
    const path = this.pathOf(row);
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await fileGuard.openConfined(path, constants.O_RDONLY);
    } catch (error) {
      if (errnoOf(error) === "ENOENT") throw new UploadError("upload_expired");
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > fileCapOf("image")) {
        throw new UploadError("upload_not_found");
      }
      // Streamed (the handle closes with the stream), so concurrent reads hold no whole file.
      return {
        bytes: handle.createReadStream(),
        size: info.size,
        path,
        mime: { mime: row.mime, contentType: row.mime, inline: true },
      };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  /** One sweep (D5); a sweep already running is joined, never doubled. */
  sweep(): Promise<SweepResult> {
    this.sweeping ??= this.runSweep()
      .catch((error: unknown): SweepResult => {
        this.log.error("upload_sweep_failed", { code: errnoOf(error) });
        return { expired: 0, partsRemoved: 0, orphansRemoved: 0, foldersRemoved: 0 };
      })
      .finally(() => {
        this.sweeping = null;
      });
    return this.sweeping;
  }

  private async runSweep(): Promise<SweepResult> {
    const now = this.now();
    const result: SweepResult = {
      expired: 0,
      partsRemoved: 0,
      orphansRemoved: 0,
      foldersRemoved: 0,
    };
    // One bad entry (a vanished folder, EACCES) is logged by code and never stops the sweep.
    const guarded = async (step: string, work: () => Promise<void>): Promise<void> => {
      try {
        await work();
      } catch (error) {
        this.log.warn("upload_sweep_entry_failed", { step, code: errnoOf(error) });
      }
    };
    // Expired files go, rows stay as deleted (the chat reads `expiresAt`, not the file).
    for (const row of liveUploads(this.db)) {
      if (row.expiresAt > now) continue;
      await guarded("expire", async () => {
        await this.removeNames(row);
        markUploadDeleted(this.db, row.id, now);
        result.expired += 1;
      });
    }
    const live = new Map(liveUploads(this.db).map((row) => [row.id, row]));
    const deleted = deletedUploadIds(this.db);
    let folders: string[] = [];
    await guarded("list_root", async () => {
      folders = (await readdir(this.root, { withFileTypes: true }))
        .filter(
          (entry) =>
            entry.isDirectory() &&
            (entry.name === STAGED || UUID.test(entry.name) || HASHED_FOLDER.test(entry.name)),
        )
        .map((entry) => entry.name);
    });
    for (const folder of folders) {
      const dir = join(this.root, folder);
      await guarded("folder", async () => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          if (!entry.isFile()) continue;
          await guarded("file", async () => {
            const path = join(dir, entry.name);
            const mtime = (await stat(path)).mtimeMs;
            if (entry.name.startsWith(PART_PREFIX)) {
              if (now - mtime > STALE_PART_MS && (await removeFile(path))) result.partsRemoved += 1;
              return;
            }
            const ulidPart = FILE_ID.exec(entry.name)?.[1];
            const id = ulidPart ? `upl_${ulidPart}` : null;
            const row = id ? live.get(id) : undefined;
            // A file of a live row is never touched (its expiry is handled above).
            if (row !== undefined && `${ulidPart}-${row.safeName}` === entry.name) return;
            // A deleted row's file is a leftover of a crash; a file with no row may be an
            // upload that is just being recorded, so it must also be older than the lifetime.
            const leftover = id !== null && deleted.has(id);
            if ((leftover || now - mtime > this.ttlMs) && (await removeFile(path))) {
              result.orphansRemoved += 1;
            }
          });
        }
        if (folder === STAGED || this.inFlightBytes !== 0) return;
        if (HASHED_FOLDER.test(folder)) {
          const used = [...live.values()].some(
            (row) => row.sessionId !== null && uploadFolderOf(row.sessionId) === folder,
          );
          if (used) return;
        } else if (this.isLive(folder)) return;
        // A folder just made by a bind or a launch is about to be filled: leave it for now.
        if (now - (await stat(dir)).mtimeMs < FOLDER_GRACE_MS) return;
        try {
          await rmdir(dir);
          result.foldersRemoved += 1;
        } catch (error) {
          if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes(errnoOf(error))) throw error;
        }
      });
    }
    if (result.expired + result.partsRemoved + result.orphansRemoved + result.foldersRemoved > 0) {
      this.log.info("upload_sweep", { ...result });
    }
    return result;
  }
}
