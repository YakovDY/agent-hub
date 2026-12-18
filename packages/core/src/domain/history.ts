/**
 * Project history (R6, AD-26): the not-live sessions of a registered project, newest first,
 * back `historyDays`. Read on request only, never at start or on a timer.
 *
 * 1. Dirs are the project root plus every distinct stored session `cwd` under it
 *    (`listSessions({dir})` matches the exact start directory).
 * 2. Each dir is read through the transcript adapter; entries are merged by `sessionId`
 *    (the latest `lastModified` wins). The merged list is cached 30 s per project, a read in
 *    flight is shared, and a failure is not cached.
 * 3. Per request the merge is joined with the hub index: live sessions are dropped, except a
 *    removed one (FB-90, `live: true`); `state`,
 *    `removed` and `origin` come from the hub (unknown → `asleep`, `false`, `null`);
 *    `lastActivityAt` is the later of the two; items older than `historyDays` are cut; the
 *    rest is sorted by `lastActivityAt` desc, then `sessionId`, and paged by a keyset cursor
 *    (`base64url(JSON {t, id})`).
 *
 * Logs carry ids and counts only: no titles, paths or SDK messages.
 */
import { relative, sep } from "node:path";
import { type SessionHistoryItem, toTime } from "@agent-hub/contract";
import type { Logger } from "../log.ts";
import type { SessionRecord } from "../store/sessions.ts";
import { isInIgnoredFolder } from "./membership.ts";
import type { HistoryEntry, TranscriptReader } from "./transcript.ts";

/** How long a project's merged SDK list is reused. */
export const HISTORY_CACHE_MS = 30_000;

/** The SDK read failed: 503 `history_unavailable`. */
export class HistoryUnavailable extends Error {
  constructor() {
    super("history unavailable");
    this.name = "HistoryUnavailable";
  }
}

/** A `cursor` that `nextCursor` never produced: 400 `bad_request`. */
export class BadCursor extends Error {
  constructor() {
    super("bad cursor");
    this.name = "BadCursor";
  }
}

interface CursorKey {
  /** `lastActivityAt` of the last item on the previous page (epoch ms). */
  t: number;
  id: string;
}

export function encodeCursor(key: CursorKey): string {
  return Buffer.from(JSON.stringify({ t: key.t, id: key.id }), "utf8").toString("base64url");
}

/** The cursor's key; throws `BadCursor` for anything `encodeCursor` did not make. */
export function decodeCursor(cursor: string): CursorKey {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) throw new BadCursor();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new BadCursor();
  }
  if (parsed === null || typeof parsed !== "object") throw new BadCursor();
  const { t, id } = parsed as { t?: unknown; id?: unknown };
  if (typeof t !== "number" || !Number.isFinite(t) || typeof id !== "string" || id === "") {
    throw new BadCursor();
  }
  return { t, id };
}

export interface HistoryProject {
  projectId: string;
  rootPath: string;
  /** FB-50: sessions started in these subfolders are not listed (their dirs are not read). */
  ignoredFolders?: readonly string[];
}

export interface ProjectHistoryOptions {
  reader: TranscriptReader;
  /** The registered project, or null. */
  project: (projectId: string) => HistoryProject | null;
  /** Distinct stored session `cwd`s of the project. */
  knownCwds: (projectId: string) => string[];
  /** The hub's record of a session (the roster's memory), if it knows it. */
  session: (sessionId: string) => SessionRecord | undefined;
  /** FB-5: the launch or hook title the hub holds in memory for a session, if any. */
  memoryTitle?: (sessionId: string) => string | null;
  /** `historyDays` as ms. */
  historyMs: number;
  /** Reports each SDK read's outcome (`health.history`). */
  onHealth: (ok: boolean) => void;
  log?: Logger;
  /** Clock of the cache (tests inject one). */
  clock?: () => number;
  cacheMs?: number;
}

export interface HistoryPage {
  items: SessionHistoryItem[];
  nextCursor: string | null;
}

interface Merged {
  entry: HistoryEntry;
  /** The dir whose listing returned the entry. */
  dir: string;
}

interface Cached {
  dirsKey: string;
  expiresAt: number;
  merged: Merged[];
}

function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

export class ProjectHistory {
  private readonly options: ProjectHistoryOptions;
  private readonly cache = new Map<string, Cached>();
  private readonly inFlight = new Map<string, { dirsKey: string; promise: Promise<Merged[]> }>();

  constructor(options: ProjectHistoryOptions) {
    this.options = options;
  }

  /**
   * One page of the project's history. Unknown project → `"project_not_found"` (no SDK
   * call); a failed read throws `HistoryUnavailable`; a malformed cursor throws `BadCursor`.
   */
  async read(
    projectId: string,
    request: { limit: number; cursor: string | null; now: number },
  ): Promise<HistoryPage | "project_not_found"> {
    const project = this.options.project(projectId);
    if (!project) return "project_not_found";
    const after = request.cursor === null ? null : decodeCursor(request.cursor);
    const merged = await this.merged(project);
    const items = this.join(project, merged, request.now);
    const start =
      after === null
        ? 0
        : items.findIndex((item) => {
            const t = Date.parse(item.lastActivityAt);
            return t < after.t || (t === after.t && item.sessionId > after.id);
          });
    const rest = start < 0 ? [] : items.slice(start);
    const page = rest.slice(0, request.limit);
    const last = page.at(-1);
    const nextCursor =
      rest.length > page.length && last
        ? encodeCursor({ t: Date.parse(last.lastActivityAt), id: last.sessionId })
        : null;
    return { items: page, nextCursor };
  }

  /**
   * Where a session known only from history lives (E02 conversation reads): the first of
   * `projects` whose merged SDK list (cached as for `read`) holds `sessionId`, with the dir to
   * read it with: its own `cwd`, which must lie under the root (a git worktree elsewhere is
   * skipped), else (no `cwd` reported) the dir that listed it. A session the hub knows under
   * another project is skipped, as in `read`. Null when no project lists it;
   * `HistoryUnavailable` when it was not found and some SDK read failed.
   */
  async locate(
    sessionId: string,
    projects: readonly HistoryProject[],
  ): Promise<{ projectId: string; dir: string } | null> {
    let failed = false;
    for (const project of projects) {
      let merged: Merged[];
      try {
        merged = await this.merged(project);
      } catch {
        failed = true;
        continue;
      }
      const found = merged.find((item) => item.entry.sessionId === sessionId);
      if (!found) continue;
      const record = this.options.session(sessionId);
      if (record && record.projectId !== project.projectId) continue;
      // A session of a git worktree outside the root (`includeWorktrees`) is not read.
      const cwd = found.entry.cwd;
      if (cwd !== null && !isUnder(cwd, project.rootPath)) continue;
      return { projectId: project.projectId, dir: cwd ?? found.dir };
    }
    if (failed) throw new HistoryUnavailable();
    return null;
  }

  /** Root first, then each stored `cwd` under it, without duplicates. */
  private dirsOf(project: HistoryProject): string[] {
    const dirs = [project.rootPath];
    for (const cwd of this.options.knownCwds(project.projectId)) {
      if (
        isUnder(cwd, project.rootPath) &&
        !dirs.includes(cwd) &&
        !isInIgnoredFolder(relative(project.rootPath, cwd), project.ignoredFolders ?? [])
      ) {
        dirs.push(cwd);
      }
    }
    return dirs;
  }

  /** The cached merge, else one (shared) read of every dir. */
  private merged(project: HistoryProject): Promise<Merged[]> {
    const { projectId } = project;
    const dirs = this.dirsOf(project);
    const dirsKey = JSON.stringify(dirs);
    const now = (this.options.clock ?? Date.now)();
    const cached = this.cache.get(projectId);
    if (cached && cached.dirsKey === dirsKey && now < cached.expiresAt) {
      return Promise.resolve(cached.merged);
    }
    const running = this.inFlight.get(projectId);
    if (running && running.dirsKey === dirsKey) return running.promise;
    const promise = this.readDirs(projectId, dirs).then(
      (merged) => {
        const at = (this.options.clock ?? Date.now)();
        this.cache.set(projectId, {
          dirsKey,
          expiresAt: at + (this.options.cacheMs ?? HISTORY_CACHE_MS),
          merged,
        });
        return merged;
      },
      (error: unknown) => {
        this.cache.delete(projectId);
        throw error;
      },
    );
    const settle = () => {
      if (this.inFlight.get(projectId)?.promise === promise) this.inFlight.delete(projectId);
    };
    promise.then(settle, settle);
    this.inFlight.set(projectId, { dirsKey, promise });
    return promise;
  }

  private async readDirs(projectId: string, dirs: string[]): Promise<Merged[]> {
    let lists: HistoryEntry[][];
    try {
      lists = await Promise.all(dirs.map((dir) => this.options.reader.listSessions(dir)));
    } catch (error) {
      this.options.log?.warn("history_failed", {
        projectId,
        name: error instanceof Error ? error.name : "unknown",
      });
      this.options.onHealth(false);
      throw new HistoryUnavailable();
    }
    const bySession = new Map<string, Merged>();
    lists.forEach((entries, index) => {
      const dir = dirs[index] ?? "";
      for (const entry of entries) {
        const seen = bySession.get(entry.sessionId);
        if (!seen || entry.lastModified > seen.entry.lastModified) {
          bySession.set(entry.sessionId, { entry, dir });
        }
      }
    });
    const merged = [...bySession.values()];
    this.options.log?.info("history_read", { projectId, dirs: dirs.length, items: merged.length });
    this.options.onHealth(true);
    return merged;
  }

  /** The hub join for this request (never cached): non-live items within `historyDays`. */
  private join(project: HistoryProject, merged: Merged[], now: number): SessionHistoryItem[] {
    const cutoff = now - this.options.historyMs;
    const items: Array<{ t: number; item: SessionHistoryItem }> = [];
    for (const { entry, dir } of merged) {
      const record = this.options.session(entry.sessionId);
      // Known to the hub under another project: it belongs to that project's history.
      if (record && record.projectId !== project.projectId) continue;
      // FB-90: a live session is listed only when removed (it has no other way back).
      if (record?.live && record.removedAt === null) continue;
      // A git worktree outside the root (`includeWorktrees`) is another place on disk: it is
      // neither listed nor opened here (AD-20), so the list matches what "Open" can read.
      if (entry.cwd !== null && !isUnder(entry.cwd, project.rootPath)) continue;
      const t = Math.max(entry.lastModified, record?.lastActivityAt ?? Number.NEGATIVE_INFINITY);
      if (t < cutoff) continue;
      items.push({
        t,
        item: {
          sessionId: entry.sessionId,
          projectId: project.projectId,
          title:
            record?.hubTitle ??
            entry.customTitle ??
            this.options.memoryTitle?.(entry.sessionId) ??
            record?.title ??
            entry.summary,
          relativeCwd: record ? record.relativeCwd : relativeOf(project.rootPath, entry, dir),
          state: record?.state === "ended" ? "ended" : "asleep",
          removed: record ? record.removedAt !== null : false,
          ...(record?.live ? { live: true } : {}),
          lastActivityAt: toTime(t),
          createdAt: entry.createdAt === null ? null : toTime(entry.createdAt),
          origin: record ? record.origin : null,
          gitBranch: entry.gitBranch,
        },
      });
    }
    items.sort(
      (a, b) =>
        b.t - a.t ||
        (a.item.sessionId < b.item.sessionId ? -1 : a.item.sessionId > b.item.sessionId ? 1 : 0),
    );
    return items.map(({ item }) => item);
  }
}

/**
 * `relativeCwd` of a session the hub never saw: its own `cwd` when that lies under the root,
 * else the dir it was listed under (a git worktree outside the root maps to that dir).
 */
function relativeOf(rootPath: string, entry: HistoryEntry, dir: string): string {
  const cwd = entry.cwd !== null && isUnder(entry.cwd, rootPath) ? entry.cwd : dir;
  return relative(rootPath, cwd);
}
