/**
 * Artifacts (E02 AD-45, spine AD-14): files an agent shared for the user's review through the
 * hub's `share_artifact` tool. The tool only validates; the core records the share from the
 * tool's `PostToolUse` hook (the only recording path, C4), and serves the bytes on demand.
 *
 * Confinement: a path (absolute, or relative to the session's recorded `cwd`) is accepted only
 * when its realpath is a regular file under the session's own project root and at most
 * `maxBytes`. `..` and symlinks (in the file or any parent) are resolved by `realpath` before
 * the check, and every read checks again (the file is opened without following a final symlink
 * and must still be the one the check saw). Refusals log `artifact_refused {code, sessionId,
 * toolUseId}`: never the path, title, note or bytes.
 *
 * Store: index rows only, never bytes (AD-18); one row per `tool_use_id` (a repeated hook
 * inserts nothing and emits nothing). Events go out after the row is committed.
 *
 * State: on list and open each row is re-checked: a file that is gone is `missing`; a size or
 * mtime that differs from the last check means a re-hash, `changed` when the sha256 differs
 * from share time (else `ok`). `artifact.updated` fires once per persisted state change.
 */
import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { type FileHandle, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  type Artifact,
  type ArtifactState,
  EventTypes,
  type ShareFields,
  toTime,
} from "@agent-hub/contract";
import { fileGuard } from "@agent-hub/platform/fs";
import { monotonicFactory } from "ulid";
import type { EventBus } from "../events/bus.ts";
import type { Logger } from "../log.ts";
import {
  type ArtifactRow,
  countArtifacts,
  getArtifact,
  getArtifactByToolUse,
  insertArtifact,
  listArtifacts,
  updateArtifactCheck,
} from "../store/artifacts.ts";
import { inTransaction } from "../store/commands.ts";
import type { Db } from "../store/db.ts";
import { SessionNotFound } from "./conversation.ts";
import { isUnder } from "./membership.ts";
import { relativeForDisplay } from "./paths.ts";
import type { Roster } from "./roster.ts";

/** Why a path was not accepted (logged as `code`; never the path). */
export type RefusalCode = "path_outside_project" | "not_found" | "not_regular" | "too_large";

/** How a type is served: its `Content-Type`, and whether it may be shown inline. */
export interface MimeInfo {
  /** The bare type stored in the index (`text/markdown`). */
  mime: string;
  /** The response `Content-Type`. */
  contentType: string;
  /** False: served as an `attachment` only. */
  inline: boolean;
}

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".log",
  ".csv",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".html",
  ".htm",
]);

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

const OCTET: MimeInfo = {
  mime: "application/octet-stream",
  contentType: "application/octet-stream",
  inline: false,
};

/**
 * The one extension table (AD-45) both content routes use: Markdown as `text/markdown`, plain
 * text formats (HTML included) as `text/plain`, four image types, PDF; everything else (SVG
 * included) is `application/octet-stream`, served as an attachment.
 */
export function mimeOf(path: string): MimeInfo {
  const name = basename(path).toLowerCase();
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot) : "";
  if (ext === ".md" || ext === ".markdown") {
    return { mime: "text/markdown", contentType: "text/markdown; charset=utf-8", inline: true };
  }
  if (TEXT_EXTENSIONS.has(ext)) {
    return { mime: "text/plain", contentType: "text/plain; charset=utf-8", inline: true };
  }
  const image = IMAGE_TYPES[ext];
  if (image) return { mime: image, contentType: image, inline: true };
  if (ext === ".pdf") {
    return { mime: "application/pdf", contentType: "application/pdf", inline: true };
  }
  return OCTET;
}

/** A refusal the routes turn into the contract's error. */
export class ArtifactError extends Error {
  readonly code:
    | "session_not_found"
    | "artifact_not_found"
    | "artifact_missing"
    | "file_not_found"
    | "path_outside_project"
    | "artifact_too_large";
  constructor(code: ArtifactError["code"]) {
    super(code);
    this.name = "ArtifactError";
    this.code = code;
  }
}

/** Bytes to serve, read once from the confined file. */
export interface ServedFile {
  bytes: Buffer;
  /** realpath of the file read. */
  path: string;
  mime: MimeInfo;
  /** Artifacts only: the bytes' sha256 differs from share time. */
  changed?: boolean;
}

type Confined =
  | { ok: true; real: string; handle: FileHandle; stats: Stats }
  | { ok: false; code: RefusalCode };

function errnoOf(error: unknown): string {
  return String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");
}

/** The realpath of `path`'s nearest existing ancestor, with the missing rest appended. */
async function realpathOfNearest(path: string): Promise<string> {
  let base = resolve(path);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(await realpath(base), ...rest);
    } catch {
      const parent = dirname(base);
      if (parent === base) return resolve(path);
      rest.unshift(basename(base));
      base = parent;
    }
  }
}

/**
 * Opens `path` for reading when its realpath is a regular file under `root` of at most
 * `maxBytes`. The file is opened by its realpath without following a final symlink and must
 * still resolve to the same file afterwards (a swap between check and open is refused). The
 * caller closes `handle`.
 */
export async function openConfined(
  path: string,
  root: string,
  maxBytes: number,
): Promise<Confined> {
  let real: string;
  try {
    real = await realpath(path);
  } catch {
    // Nothing there: still tell an outside path apart from a missing one inside.
    return {
      ok: false,
      code: isUnder(await realpathOfNearest(path), root) ? "not_found" : "path_outside_project",
    };
  }
  if (!isUnder(real, root)) return { ok: false, code: "path_outside_project" };
  let handle: FileHandle;
  try {
    handle = await fileGuard.openConfined(real, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    const code = errnoOf(error);
    if (code === "ENOENT") return { ok: false, code: "not_found" };
    // ELOOP: the final component became a symlink after realpath.
    if (code === "ELOOP") return { ok: false, code: "path_outside_project" };
    return { ok: false, code: "not_regular" };
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      await handle.close();
      return { ok: false, code: "not_regular" };
    }
    let again: string;
    try {
      again = await realpath(path);
    } catch {
      await handle.close();
      return { ok: false, code: "not_found" };
    }
    const now = again === real ? await stat(again).catch(() => null) : null;
    if (!now || now.ino !== stats.ino || now.dev !== stats.dev || !isUnder(again, root)) {
      await handle.close();
      return { ok: false, code: "path_outside_project" };
    }
    if (stats.size > maxBytes) {
      await handle.close();
      return { ok: false, code: "too_large" };
    }
    return { ok: true, real, handle, stats };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

/** Reads at most `maxBytes + 1` bytes from the start of the file (more = too large). */
async function readBounded(handle: FileHandle, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  const chunk = Buffer.allocUnsafe(1 << 16);
  for (;;) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, total);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes) return null;
    chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks, total);
}

/** Streams the file through sha256; null when it grew past `maxBytes` meanwhile. */
async function hashBounded(handle: FileHandle, maxBytes: number): Promise<string | null> {
  const hash = createHash("sha256");
  let total = 0;
  const chunk = Buffer.allocUnsafe(1 << 16);
  for (;;) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, total);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes) return null;
    hash.update(chunk.subarray(0, bytesRead));
  }
  return hash.digest("hex");
}

export interface ArtifactServiceOptions {
  /** The unprefixed provider: its share keys are stored as they come. */
  defaultProvider: () => string | null;
  db: Db;
  bus: EventBus;
  log: Logger;
  roster: Pick<Roster, "entry" | "wireIfInRoster">;
  /** realpath of a registered project's root, or null. */
  projectRoot: (projectId: string) => string | null;
  /**
   * The session's project and directory for `/file` (the conversation service's `locate`):
   * throws for an unknown session.
   */
  locate: (sessionId: string) => Promise<{ projectId: string; dir: string }>;
  /** `artifactMaxBytes`. */
  maxBytes: number;
  now?: () => number;
  newId?: () => string;
}

/** Moved to `@agent-hub/contract` (the Claude plugin imports it there); kept as a re-export. */
export type { ShareFields };

/** What `onHook` needs of a hook signal; the Claude hook signal fits it structurally. */
export interface ShareSignal {
  event: string;
  meta: { session_id: string };
  share?: ShareFields;
}

/** One share as a plugin reports it (`artifact.shared`); `key` makes a replay a no-op. */
export interface SharedArtifact {
  sessionId: string;
  path: string;
  title: string;
  note?: string | null;
  key?: string;
}

export class ArtifactService {
  private readonly options: ArtifactServiceOptions;
  private readonly now: () => number;
  private readonly newId: () => string;
  /** Re-checks per artifact run one at a time (one `artifact.updated` per transition). */
  private readonly checking = new Map<string, Promise<unknown>>();

  constructor(options: ArtifactServiceOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    // Monotonic: shares in the same millisecond still list newest first (id breaks the tie).
    const nextUlid = monotonicFactory();
    this.newId = options.newId ?? (() => `art_${nextUlid()}`);
  }

  /** Artifacts of a session (`Session.artifactCount`). */
  count(sessionId: string): number {
    try {
      return countArtifacts(this.options.db, sessionId);
    } catch {
      return 0;
    }
  }

  /**
   * Records a share from an admitted `PostToolUse` of the share tool; any other hook is
   * ignored. Resolves when the share was recorded or refused (never throws).
   */
  async onHook(signal: ShareSignal): Promise<void> {
    const share = signal.share;
    if (!share || signal.event !== "PostToolUse") return;
    await this.onShared({
      sessionId: signal.meta.session_id,
      path: share.path,
      title: share.title,
      note: share.note,
      key: share.toolUseId,
    });
  }

  /**
   * Records one share (a plugin's `artifact.shared` event, FB-49 P5): idempotent on `key` (a
   * replayed share adds no second artifact), confined to the session's project root. Resolves
   * when the share was recorded or refused (never throws).
   */
  async onShared(shared: SharedArtifact): Promise<void> {
    const { db, log } = this.options;
    const sessionId = shared.sessionId;
    const share = {
      path: shared.path,
      title: shared.title,
      note: shared.note ?? null,
      toolUseId: "",
    };
    // `hookSeen` is reported for hooks of sessions the roster did not create: only known ones.
    const entry = this.options.roster.entry(sessionId);
    if (!entry) return;
    const { record } = entry;
    // The store's `tool_use_id` is unique: the unprefixed provider's keys are raw tool-use ids
    // (as before), another provider's are scoped by their session so two plugins can reuse a key.
    share.toolUseId =
      shared.key === undefined
        ? `share_${this.newId()}`
        : record.provider === this.options.defaultProvider()
          ? shared.key
          : `${sessionId}#${shared.key}`;
    const root = this.options.projectRoot(record.projectId);
    if (root === null) return;
    try {
      if (getArtifactByToolUse(db, share.toolUseId)) return;
    } catch (error) {
      log.error("artifact_store_failed", { sessionId, code: errnoOf(error) });
      return;
    }
    const refuse = (code: RefusalCode) =>
      log.info("artifact_refused", { code, sessionId, toolUseId: share.toolUseId });
    const target = isAbsolute(share.path) ? share.path : resolve(record.cwd, share.path);
    let row: ArtifactRow;
    try {
      const confined = await openConfined(target, root, this.options.maxBytes);
      if (!confined.ok) return refuse(confined.code);
      const { real, handle, stats } = confined;
      let sha256: string | null;
      try {
        sha256 = await hashBounded(handle, this.options.maxBytes);
      } finally {
        await handle.close();
      }
      if (sha256 === null) return refuse("too_large");
      row = {
        id: this.newId(),
        sessionId,
        projectId: record.projectId,
        toolUseId: share.toolUseId,
        path: real,
        relPath: relativeForDisplay(relative(root, real)),
        title: share.title,
        note: share.note,
        mime: mimeOf(real).mime,
        size: stats.size,
        sha256,
        mtimeMs: Math.trunc(stats.mtimeMs),
        state: "ok",
        sharedAt: this.now(),
      };
    } catch (error) {
      log.error("artifact_share_failed", {
        sessionId,
        toolUseId: share.toolUseId,
        code: errnoOf(error),
      });
      return;
    }
    let inserted: boolean;
    try {
      inserted = inTransaction(db, () => insertArtifact(db, row));
    } catch (error) {
      log.error("artifact_store_failed", { sessionId, code: errnoOf(error) });
      return;
    }
    if (!inserted) return;
    log.info("artifact_shared", {
      artifactId: row.id,
      sessionId,
      toolUseId: row.toolUseId,
      mime: row.mime,
      size: row.size,
    });
    this.options.bus.publish(EventTypes.artifactShared, { artifact: toWire(row) });
    const session = this.options.roster.wireIfInRoster(sessionId, row.sharedAt);
    if (session) this.options.bus.publish(EventTypes.sessionUpdated, { session });
  }

  /**
   * The session's artifacts, newest first, each re-checked. `ArtifactError(session_not_found)`
   * for a session the hub does not know (in the roster or the history of a registered project).
   */
  async list(sessionId: string): Promise<Artifact[]> {
    const rows = listArtifacts(this.options.db, sessionId);
    if (rows.length === 0) await this.located(sessionId);
    const out: Artifact[] = [];
    for (const row of rows) out.push(toWire(await this.recheck(row)));
    return out;
  }

  /** The session an artifact was shared in; null: no such artifact. */
  sessionOf(artifactId: string): string | null {
    return getArtifact(this.options.db, artifactId)?.sessionId ?? null;
  }

  /** The artifact's current bytes, confined and re-checked. */
  async open(artifactId: string): Promise<ServedFile> {
    const row = getArtifact(this.options.db, artifactId);
    if (!row) throw new ArtifactError("artifact_not_found");
    const root = this.options.projectRoot(row.projectId);
    if (root === null) throw new ArtifactError("artifact_not_found");
    return this.serialized(row.id, async () => {
      const current = getArtifact(this.options.db, artifactId) ?? row;
      const confined = await openConfined(current.path, root, this.options.maxBytes);
      if (!confined.ok) {
        if (confined.code === "not_found" || confined.code === "not_regular") {
          this.persist(current, { state: "missing", size: current.size, mtimeMs: current.mtimeMs });
          throw new ArtifactError("artifact_missing");
        }
        if (confined.code === "too_large") throw new ArtifactError("artifact_too_large");
        throw new ArtifactError("path_outside_project");
      }
      const { handle, stats, real } = confined;
      let bytes: Buffer | null;
      try {
        bytes = await readBounded(handle, this.options.maxBytes);
      } finally {
        await handle.close();
      }
      if (bytes === null) throw new ArtifactError("artifact_too_large");
      const changed = createHash("sha256").update(bytes).digest("hex") !== current.sha256;
      this.persist(current, {
        state: changed ? "changed" : "ok",
        size: bytes.length,
        mtimeMs: Math.trunc(stats.mtimeMs),
      });
      return { bytes, path: real, mime: mimeOf(real), changed };
    });
  }

  /**
   * A file a conversation of the session mentions (spine AD-14): `path` absolute or relative
   * to the session's directory, confined to its project root like a share. Nothing is recorded.
   */
  async openFile(
    sessionId: string,
    path: string,
    options: { noNetworkPaths?: boolean } = {},
  ): Promise<ServedFile> {
    const located = await this.located(sessionId);
    const root = this.options.projectRoot(located.projectId);
    if (root === null) throw new ArtifactError("session_not_found");
    const target = isAbsolute(path) ? path : resolve(located.dir, path);
    // Another hub's path: merely resolving `\\host\share` makes Windows sign in to that host.
    if (options.noNetworkPaths && /^[\\/]{2}/.test(path) && !isUnder(resolve(target), root)) {
      throw new ArtifactError("path_outside_project");
    }
    const confined = await openConfined(target, root, this.options.maxBytes);
    if (!confined.ok) {
      if (confined.code === "path_outside_project") {
        throw new ArtifactError("path_outside_project");
      }
      if (confined.code === "too_large") throw new ArtifactError("artifact_too_large");
      throw new ArtifactError("file_not_found");
    }
    const { handle, real } = confined;
    let bytes: Buffer | null;
    try {
      bytes = await readBounded(handle, this.options.maxBytes);
    } finally {
      await handle.close();
    }
    if (bytes === null) throw new ArtifactError("artifact_too_large");
    return { bytes, path: real, mime: mimeOf(real) };
  }

  private async located(sessionId: string): Promise<{ projectId: string; dir: string }> {
    try {
      return await this.options.locate(sessionId);
    } catch (error) {
      if (error instanceof ArtifactError) throw error;
      if (error instanceof SessionNotFound) {
        throw new ArtifactError("session_not_found");
      }
      throw error;
    }
  }

  /** The list's re-check: stat, re-hash only when size or mtime moved (or it was missing). */
  private recheck(row: ArtifactRow): Promise<ArtifactRow> {
    return this.serialized(row.id, async () => {
      const current = getArtifact(this.options.db, row.id) ?? row;
      const root = this.options.projectRoot(current.projectId);
      if (root === null) return current;
      let stats: Stats;
      try {
        stats = await stat(current.path);
      } catch {
        return this.persist(current, {
          state: "missing",
          size: current.size,
          mtimeMs: current.mtimeMs,
        });
      }
      if (!stats.isFile()) {
        return this.persist(current, {
          state: "missing",
          size: current.size,
          mtimeMs: current.mtimeMs,
        });
      }
      const mtimeMs = Math.trunc(stats.mtimeMs);
      if (
        current.state !== "missing" &&
        stats.size === current.size &&
        mtimeMs === current.mtimeMs
      ) {
        return current;
      }
      if (stats.size > this.options.maxBytes) {
        return this.persist(current, { state: "changed", size: stats.size, mtimeMs });
      }
      const confined = await openConfined(current.path, root, this.options.maxBytes);
      if (!confined.ok) {
        // Moved out of the project: the open route refuses it; the state is left as it was.
        if (confined.code === "path_outside_project") return current;
        if (confined.code === "too_large") {
          return this.persist(current, { state: "changed", size: stats.size, mtimeMs });
        }
        return this.persist(current, {
          state: "missing",
          size: current.size,
          mtimeMs: current.mtimeMs,
        });
      }
      let sha256: string | null;
      try {
        sha256 = await hashBounded(confined.handle, this.options.maxBytes);
      } finally {
        await confined.handle.close();
      }
      const state: ArtifactState = sha256 === current.sha256 ? "ok" : "changed";
      return this.persist(current, {
        state,
        size: confined.stats.size,
        mtimeMs: Math.trunc(confined.stats.mtimeMs),
      });
    });
  }

  /** Stores a check; `artifact.updated` when the state changed. Store errors are logged. */
  private persist(
    row: ArtifactRow,
    check: { state: ArtifactState; size: number; mtimeMs: number },
  ): ArtifactRow {
    if (check.state === row.state && check.size === row.size && check.mtimeMs === row.mtimeMs) {
      return row;
    }
    const { db, log, bus } = this.options;
    try {
      updateArtifactCheck(db, row.id, check);
    } catch (error) {
      log.error("artifact_store_failed", { artifactId: row.id, code: errnoOf(error) });
      return row;
    }
    const next: ArtifactRow = { ...row, ...check };
    if (check.state !== row.state) {
      log.info("artifact_state", {
        artifactId: row.id,
        sessionId: row.sessionId,
        state: check.state,
      });
      bus.publish(EventTypes.artifactUpdated, { artifact: toWire(next) });
    }
    return next;
  }

  private serialized<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.checking.get(id) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => {});
    this.checking.set(id, tail);
    void tail.then(() => {
      if (this.checking.get(id) === tail) this.checking.delete(id);
    });
    return run;
  }
}

export function toWire(row: ArtifactRow): Artifact {
  return {
    artifactId: row.id,
    sessionId: row.sessionId,
    projectId: row.projectId,
    path: row.path,
    relativePath: row.relPath,
    title: row.title,
    note: row.note,
    mime: row.mime,
    size: row.size,
    sha256: row.sha256,
    sharedAt: toTime(row.sharedAt),
    toolUseId: row.toolUseId,
    state: row.state,
  };
}
