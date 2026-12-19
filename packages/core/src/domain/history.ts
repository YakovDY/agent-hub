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
 * FB-49 P14: every other connected provider that declares `history` adds its own source
 * (`history.list {projectRoot, cursor, limit}`), paged by `nextCursor` up to `PLUGIN_MAX_PAGES`
 * pages and `PLUGIN_MAX_ITEMS` entries, and stopped early once a newest-first page reaches back
 * past `historyDays`. Each (project, provider) pair has its own 30 s cache and shared read; a
 * provider that disconnects loses it (`forgetProvider`). Ids are the core's prefixed ids; an entry
 * whose id is not the provider's own, whose `cwd` lies outside the root or in an ignored folder
 * is dropped. A failing or slow plugin is logged (id and code) and its history is left out; it
 * never hides the other sources and never becomes `history_unavailable`. Claude's own failure is
 * `history_unavailable` only when no plugin source answered (Claude is then the only history
 * left to show, or none), else the plugins' history is shown without it and `health.history`
 * reports the failure.
 *
 * Logs carry ids and counts only: no titles, paths or SDK messages.
 */
import { type SessionHistoryItem, toTime } from "@agent-hub/contract";
import { CLAUDE_PROVIDER } from "@agent-hub/contract/provider";
import type { OpArgs, OpValue } from "@agent-hub/contract/provider/v2";
import { ApiError } from "../api/errors.ts";
import type { Logger } from "../log.ts";
import type { SessionRecord } from "../store/sessions.ts";
import { isInIgnoredFolder, isUnder, relativeCwdOf } from "./membership.ts";
import type { HistoryEntry, TranscriptReader } from "./transcript.ts";

/** How long a project's merged SDK list is reused. */
export const HISTORY_CACHE_MS = 30_000;

/** Pages of one plugin's `history.list` the hub follows per read. */
export const PLUGIN_MAX_PAGES = 10;
/** Entries of one plugin the hub keeps per read. */
export const PLUGIN_MAX_ITEMS = 2000;
/** `limit` the hub asks a plugin page for. */
const PLUGIN_PAGE = 200;
/** All pages of one plugin read must end within this. */
export const PLUGIN_READ_MS = 20_000;

/** The other providers' history source (the core's wiring over the provider gateway). */
export interface HistoryPlugins {
  /** Connected providers other than Claude that declare `history`. */
  providers(): string[];
  list(provider: string, args: OpArgs<"history.list">): Promise<OpValue<"history.list">>;
  /** The core's id of the provider's own session id. */
  coreId(provider: string, ownId: string): string;
  /** The provider's own id of a core id; null when the id is not this provider's. */
  ownId(provider: string, coreId: string): string | null;
}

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
  /** FB-49 P14: the history of the other providers; absent means Claude's only. */
  plugins?: HistoryPlugins;
  /** Overall deadline of one plugin's read (tests inject a short one). */
  pluginReadMs?: number;
}

export interface HistoryPage {
  items: SessionHistoryItem[];
  nextCursor: string | null;
}

interface Merged {
  entry: HistoryEntry;
  /** The dir whose listing returned the entry. */
  dir: string;
  /** The entry's provider; absent means Claude. */
  provider?: string;
  /** A plugin entry's own state (Claude's is derived from the hub's record). */
  state?: "asleep" | "ended";
}

interface Cached {
  dirsKey: string;
  expiresAt: number;
  merged: Merged[];
}

export class ProjectHistory {
  private readonly options: ProjectHistoryOptions;
  private readonly cache = new Map<string, Cached>();
  private readonly inFlight = new Map<string, { dirsKey: string; promise: Promise<Merged[]> }>();
  /** FB-49 P14: per `project \0 provider`; a provider's entries are dropped when it goes away. */
  private readonly pluginCache = new Map<string, Cached>();
  private readonly pluginInFlight = new Map<
    string,
    { dirsKey: string; promise: Promise<Merged[]> }
  >();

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
    const merged = await this.allMerged(project);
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
    const plugin = this.providerOfId(sessionId);
    for (const project of projects) {
      let merged: Merged[];
      try {
        merged =
          plugin === null ? await this.merged(project) : await this.pluginMerged(project, plugin);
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

  /**
   * The connected plugin (not Claude) whose own session id `sessionId` is, by its prefix; null
   * for a Claude id or an id of no connected history provider.
   */
  providerOfId(sessionId: string): string | null {
    const plugins = this.options.plugins;
    if (!plugins) return null;
    for (const provider of plugins.providers()) {
      if (sessionId.startsWith(`${provider}:`) && plugins.ownId(provider, sessionId) !== null) {
        return provider;
      }
    }
    return null;
  }

  /** A provider went away: its kept entries and reads are dropped. */
  forgetProvider(provider: string): void {
    for (const key of [...this.pluginCache.keys()]) {
      if (key.endsWith(`\u0000${provider}`)) this.pluginCache.delete(key);
    }
    for (const key of [...this.pluginInFlight.keys()]) {
      if (key.endsWith(`\u0000${provider}`)) this.pluginInFlight.delete(key);
    }
  }

  /** Claude's merge, plus every other history provider's; see the header for failures. */
  private async allMerged(project: HistoryProject): Promise<Merged[]> {
    const providers = this.options.plugins?.providers() ?? [];
    if (providers.length === 0) return this.merged(project);
    const [claude, ...others] = await Promise.allSettled([
      this.merged(project),
      ...providers.map((provider) => this.pluginMerged(project, provider)),
    ]);
    const lists = others.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
    if (claude?.status === "rejected" && lists.length === 0) throw claude.reason;
    return [...(claude?.status === "fulfilled" ? claude.value : []), ...lists.flat()];
  }

  /** One plugin's cached (or shared, or fresh) entries of a project; rejects when it fails. */
  private pluginMerged(project: HistoryProject, provider: string): Promise<Merged[]> {
    const key = `${project.projectId}\u0000${provider}`;
    const dirsKey = JSON.stringify([project.rootPath, project.ignoredFolders ?? []]);
    const now = (this.options.clock ?? Date.now)();
    const cached = this.pluginCache.get(key);
    if (cached && cached.dirsKey === dirsKey && now < cached.expiresAt) {
      return Promise.resolve(cached.merged);
    }
    const running = this.pluginInFlight.get(key);
    if (running && running.dirsKey === dirsKey) return running.promise;
    const promise: Promise<Merged[]> = this.readPlugin(project, provider).then(
      (merged) => {
        // A provider forgotten while the read ran is not cached again.
        if (this.pluginInFlight.get(key)?.promise === promise) {
          this.pluginCache.set(key, {
            dirsKey,
            expiresAt:
              (this.options.clock ?? Date.now)() + (this.options.cacheMs ?? HISTORY_CACHE_MS),
            merged,
          });
        }
        return merged;
      },
      (error: unknown) => {
        this.pluginCache.delete(key);
        this.options.log?.warn("history_plugin_failed", {
          projectId: project.projectId,
          provider,
          code: errorCode(error),
        });
        throw error;
      },
    );
    const settle = () => {
      if (this.pluginInFlight.get(key)?.promise === promise) this.pluginInFlight.delete(key);
    };
    promise.then(settle, settle);
    this.pluginInFlight.set(key, { dirsKey, promise });
    return promise;
  }

  private async readPlugin(project: HistoryProject, provider: string): Promise<Merged[]> {
    const plugins = this.options.plugins;
    if (!plugins) return [];
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("timeout")),
        this.options.pluginReadMs ?? PLUGIN_READ_MS,
      );
      timer.unref();
    });
    try {
      return await Promise.race([this.pagePlugin(project, provider, plugins), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async pagePlugin(
    project: HistoryProject,
    provider: string,
    plugins: HistoryPlugins,
  ): Promise<Merged[]> {
    const cutoff = (this.options.clock ?? Date.now)() - this.options.historyMs;
    const byId = new Map<string, Merged>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    let seen = 0;
    let newestFirst = true;
    let previous = Number.POSITIVE_INFINITY;
    for (;;) {
      const page = await plugins.list(provider, {
        projectRoot: project.rootPath,
        ...(cursor === undefined ? {} : { cursor }),
        limit: PLUGIN_PAGE,
      });
      pages += 1;
      seen += page.items.length;
      let last = Number.POSITIVE_INFINITY;
      for (const item of page.items) {
        const t = Date.parse(item.lastActivityAt);
        if (Number.isFinite(t)) {
          if (t > previous) newestFirst = false;
          previous = t;
          last = t;
        }
        const entry = this.pluginEntry(project, provider, plugins, item);
        if (entry === null) continue;
        const seenEntry = byId.get(entry.entry.sessionId);
        if (!seenEntry || entry.entry.lastModified > seenEntry.entry.lastModified) {
          byId.set(entry.entry.sessionId, entry);
        }
      }
      const next = page.nextCursor;
      if (next === null || next === "" || cursors.has(next) || page.items.length === 0) break;
      cursors.add(next);
      if (pages >= PLUGIN_MAX_PAGES || seen >= PLUGIN_MAX_ITEMS) break;
      // Newest first so far, and this page already reaches past `historyDays`: nothing newer follows.
      if (newestFirst && last < cutoff) break;
      cursor = next;
    }
    const merged = [...byId.values()];
    this.options.log?.info("history_plugin_read", {
      projectId: project.projectId,
      provider,
      pages,
      listed: seen,
      items: merged.length,
    });
    return merged;
  }

  /** A plugin's entry as the hub's, or null when it is not this provider's own or not in the project. */
  private pluginEntry(
    project: HistoryProject,
    provider: string,
    plugins: HistoryPlugins,
    item: OpValue<"history.list">["items"][number],
  ): Merged | null {
    const id = plugins.coreId(provider, item.sessionId);
    // A plugin never lists a session of another provider (nor an unprefixed id of its own).
    if (!id.startsWith(`${provider}:`) || plugins.ownId(provider, id) !== item.sessionId) {
      return null;
    }
    if (!isUnder(item.cwd, project.rootPath)) return null;
    if (
      isInIgnoredFolder(relativeCwdOf(project.rootPath, item.cwd), project.ignoredFolders ?? [])
    ) {
      return null;
    }
    const t = Date.parse(item.lastActivityAt);
    if (!Number.isFinite(t)) return null;
    const created = item.createdAt === null ? null : Date.parse(item.createdAt);
    return {
      entry: {
        sessionId: id,
        title: item.title,
        customTitle: null,
        summary: item.title,
        lastModified: t,
        createdAt: created === null || Number.isNaN(created) ? null : created,
        gitBranch: item.gitBranch,
        cwd: item.cwd,
      },
      dir: item.cwd,
      provider,
      state: item.state,
    };
  }

  /** Root first, then each stored `cwd` under it, without duplicates. */
  private dirsOf(project: HistoryProject): string[] {
    const dirs = [project.rootPath];
    for (const cwd of this.options.knownCwds(project.projectId)) {
      if (
        isUnder(cwd, project.rootPath) &&
        !dirs.includes(cwd) &&
        !isInIgnoredFolder(relativeCwdOf(project.rootPath, cwd), project.ignoredFolders ?? [])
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
    // With another history provider connected every item names its provider (an absent one is
    // read by the web as the first provider of the list); with Claude alone the wire is unchanged.
    const named = (this.options.plugins?.providers().length ?? 0) > 0;
    for (const { entry, dir, provider, state } of merged) {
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
          state: (record ? record.state : state) === "ended" ? "ended" : "asleep",
          removed: record ? record.removedAt !== null : false,
          ...(record?.live ? { live: true } : {}),
          lastActivityAt: toTime(t),
          createdAt: entry.createdAt === null ? null : toTime(entry.createdAt),
          origin: record ? record.origin : null,
          gitBranch: entry.gitBranch,
          ...(named || provider !== undefined ? { provider: provider ?? CLAUDE_PROVIDER } : {}),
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

/** A failure's code for the log: the API's, else `timeout` or `internal`. */
function errorCode(error: unknown): string {
  if (error instanceof ApiError) return error.code;
  return error instanceof Error && error.message === "timeout" ? "timeout" : "internal";
}

/**
 * `relativeCwd` of a session the hub never saw: its own `cwd` when that lies under the root,
 * else the dir it was listed under (a git worktree outside the root maps to that dir).
 */
function relativeOf(rootPath: string, entry: HistoryEntry, dir: string): string {
  const cwd = entry.cwd !== null && isUnder(entry.cwd, rootPath) ? entry.cwd : dir;
  return relativeCwdOf(rootPath, cwd);
}
