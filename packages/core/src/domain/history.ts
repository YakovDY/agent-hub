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
 * past `historyDays`. Each (project, provider) pair is one source: its last good list (kept while
 * the provider stays connected, `forgetProvider` clears it), a 30 s freshness, a failure
 * remembered for 30 s and one shared read whose page loop ends at its deadline. Ids are the
 * core's prefixed ids; an entry whose id is not the provider's own, whose `cwd` is not normalised,
 * lies outside the root or in an ignored folder is dropped. A request waits for the plugins at
 * most `PLUGIN_WAIT_MS` beyond the default provider's list; a source that failed or is not read
 * yet is named in `incomplete` (`loading` for the unread). A plugin never becomes
 * `history_unavailable`; the default provider failing does, unless plugin entries remain to show.
 *
 * Logs carry ids and counts only: no titles, paths or SDK messages.
 */
import { normalize } from "node:path";
import { type SessionHistoryItem, toTime } from "@agent-hub/contract";
import type { OpArgs, OpValue } from "@agent-hub/contract/provider/v2";
import { ApiError } from "../api/errors.ts";
import type { Logger } from "../log.ts";
import type { SessionRecord } from "../store/sessions.ts";
import { foreignIsUnder, foreignRelativeCwd } from "./foreign-paths.ts";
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
/** Projects asked at a time when a plugin session is located. */
const LOCATE_PARALLEL = 4;
/** All pages of one plugin read must end within this. */
export const PLUGIN_READ_MS = 20_000;
/** A request waits this long for the plugins beyond the default provider's list. */
export const PLUGIN_WAIT_MS = 1500;

/** The other providers' history source (the core's wiring over the provider gateway). */
export interface HistoryPlugins {
  /**
   * Connected providers other than the default one that declare `history`. FB-83: with `owner`
   * null those of this computer, with a machine's id that machine alone; absent: all.
   */
  providers(owner?: string | null): string[];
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
  /** The root as its owner knows it; a string of another computer when `owner` is set. */
  rootPath: string;
  /** FB-83: the machine that owns the project; null or absent for this computer. */
  owner?: string | null;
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
  /**
   * The unprefixed provider's id: the owner of `reader` and of every item without a provider;
   * null when none is connected.
   */
  defaultProvider: string | null;
  /** FB-49 P14: the history of the other providers; absent means the default provider's only. */
  plugins?: HistoryPlugins;
  /** Overall deadline of one plugin's read (tests inject a short one). */
  pluginReadMs?: number;
  /** How long a request waits for plugins beyond the default list (tests inject one). */
  pluginWaitMs?: number;
}

export interface HistoryPage {
  items: SessionHistoryItem[];
  nextCursor: string | null;
  /** Providers whose sessions are missing (failed or not read yet); absent when complete. */
  incomplete?: string[];
  /** The part of `incomplete` still being read. */
  loading?: string[];
}

interface Merged {
  entry: HistoryEntry;
  /** The dir whose listing returned the entry. */
  dir: string;
  /** The entry's provider; absent means the default provider. */
  provider?: string;
  /** A plugin entry's own state (the default provider's is derived from the hub's record). */
  state?: "asleep" | "ended";
}

/** What the page loop of one read checks between pages. */
interface ReadToken {
  ended: boolean;
}

/** One plugin's list of one project: the last good list and the state of the next read. */
interface Source {
  dirsKey: string;
  /** The last good list (kept while the provider stays connected). */
  merged: Merged[] | null;
  /** The list is fresh until this time. */
  expiresAt: number;
  /** A failed read is not tried again before this time. */
  failedUntil: number;
  /** The read in flight (never rejects). */
  running: Promise<void> | null;
  token: ReadToken | null;
}

/** A request's view of a source. */
interface SourceView {
  merged: Merged[];
  state: "ok" | "failed" | "loading";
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
  /** FB-49 P14: one source per `project \0 provider`. */
  private readonly sources = new Map<string, Source>();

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
    const all = await this.allMerged(project);
    const items = this.join(project, all.merged, request.now);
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
    return {
      items: page,
      nextCursor,
      ...(all.incomplete.length > 0 ? { incomplete: all.incomplete } : {}),
      ...(all.loading.length > 0 ? { loading: all.loading } : {}),
    };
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
  ): Promise<{ projectId: string; dir: string; title: string | null } | null> {
    const plugin = this.providerOfId(sessionId);
    if (plugin !== null) {
      // FB-83: a machine's session lies only in its own projects, a local one only in local ones.
      const local = this.options.plugins?.providers(null).includes(plugin) === true;
      return this.locatePlugin(
        sessionId,
        plugin,
        projects.filter((project) => (project.owner ?? null) === (local ? null : plugin)),
      );
    }
    let failed = false;
    for (const project of projects) {
      // FB-83 (AD-119): the default provider's reader never sees a machine's root.
      if (project.owner != null) continue;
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
      return {
        projectId: project.projectId,
        dir: cwd ?? found.dir,
        title: this.titleOf(found.entry, record),
      };
    }
    if (failed) throw new HistoryUnavailable();
    return null;
  }

  /** A plugin's session: only that plugin is asked, a few projects at a time, to the first hit. */
  private async locatePlugin(
    sessionId: string,
    provider: string,
    projects: readonly HistoryProject[],
  ): Promise<{ projectId: string; dir: string; title: string | null } | null> {
    let failed = false;
    for (let at = 0; at < projects.length; at += LOCATE_PARALLEL) {
      const chunk = projects.slice(at, at + LOCATE_PARALLEL);
      const views = await Promise.all(
        chunk.map(async (project) => {
          await this.ensure(project, provider);
          return this.view(project, provider);
        }),
      );
      for (const [index, view] of views.entries()) {
        const project = chunk[index] as HistoryProject;
        if (view.state === "failed" && view.merged.length === 0) failed = true;
        const found = view.merged.find((item) => item.entry.sessionId === sessionId);
        if (!found) continue;
        const record = this.options.session(sessionId);
        if (record && record.projectId !== project.projectId) continue;
        return {
          projectId: project.projectId,
          dir: found.entry.cwd ?? found.dir,
          title: this.titleOf(found.entry, record),
        };
      }
    }
    if (failed) throw new HistoryUnavailable();
    return null;
  }

  /**
   * The connected plugin (not the default provider) whose own session id `sessionId` is, by its
   * prefix; null for a default-provider id or an id of no connected history provider.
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

  /** A provider went away: its kept lists are dropped and its reads in flight are ended. */
  forgetProvider(provider: string): void {
    for (const [key, source] of [...this.sources]) {
      if (!key.endsWith(`\u0000${provider}`)) continue;
      if (source.token) source.token.ended = true;
      this.sources.delete(key);
    }
  }

  /**
   * The default provider's merge plus every other history provider's. A request waits for the
   * plugins at most `pluginWaitMs` beyond the default list; a read that is not done goes on and
   * fills its cache. Failed or unfinished sources are named in `incomplete` (`loading` for the
   * unfinished). The default provider failing with no plugin entries to show is
   * `HistoryUnavailable`.
   */
  private async allMerged(
    project: HistoryProject,
  ): Promise<{ merged: Merged[]; incomplete: string[]; loading: string[] }> {
    const owner = project.owner ?? null;
    const providers = this.options.plugins?.providers(owner) ?? [];
    if (providers.length === 0)
      return {
        merged: owner === null ? await this.merged(project) : [],
        incomplete: [],
        loading: [],
      };
    // FB-83 (AD-119): the default provider is never asked about a machine's project.
    const base = (owner === null ? this.merged(project) : Promise.resolve<Merged[]>([])).then(
      (merged) => ({ merged }),
      (error: unknown) => ({ error }),
    );
    const reads = providers.map((provider) => this.ensure(project, provider));
    const first = await base;
    let timer: NodeJS.Timeout | undefined;
    const wait = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.options.pluginWaitMs ?? PLUGIN_WAIT_MS);
      timer.unref();
    });
    await Promise.race([Promise.all(reads), wait]);
    clearTimeout(timer);
    const incomplete: string[] = [];
    const loading: string[] = [];
    const lists: Merged[][] = [];
    for (const provider of providers) {
      const view = this.view(project, provider);
      lists.push(view.merged);
      if (view.state !== "ok") incomplete.push(provider);
      if (view.state === "loading") loading.push(provider);
    }
    const all = lists.flat();
    if ("error" in first) {
      if (all.length === 0) throw first.error;
      if (this.options.defaultProvider !== null) {
        incomplete.unshift(this.options.defaultProvider);
      }
      return { merged: all, incomplete, loading };
    }
    return { merged: [...first.merged, ...all], incomplete, loading };
  }

  private sourceOf(project: HistoryProject, provider: string): Source {
    const key = `${project.projectId}\u0000${provider}`;
    const dirsKey = JSON.stringify([project.rootPath, project.ignoredFolders ?? []]);
    const held = this.sources.get(key);
    if (held && held.dirsKey === dirsKey) return held;
    if (held?.token) held.token.ended = true;
    const source: Source = {
      dirsKey,
      merged: null,
      expiresAt: 0,
      failedUntil: 0,
      running: null,
      token: null,
    };
    this.sources.set(key, source);
    return source;
  }

  /** Starts a read of the source unless it is fresh, running or failed a moment ago; settles when it ends. */
  private ensure(project: HistoryProject, provider: string): Promise<void> {
    const source = this.sourceOf(project, provider);
    const now = (this.options.clock ?? Date.now)();
    if (source.running) return source.running;
    if ((source.merged !== null && now < source.expiresAt) || now < source.failedUntil) {
      return Promise.resolve();
    }
    const token: ReadToken = { ended: false };
    source.token = token;
    const plugins = this.options.plugins;
    if (!plugins) return Promise.resolve();
    const key = `${project.projectId}\u0000${provider}`;
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        token.ended = true;
        reject(new Error("timeout"));
      }, this.options.pluginReadMs ?? PLUGIN_READ_MS);
      timer.unref();
    });
    const running: Promise<void> = Promise.race([
      this.pagePlugin(project, provider, plugins, token),
      deadline,
    ]).then(
      (merged) => {
        clearTimeout(timer);
        if (this.sources.get(key) === source && !token.ended) {
          source.merged = merged;
          source.expiresAt =
            (this.options.clock ?? Date.now)() + (this.options.cacheMs ?? HISTORY_CACHE_MS);
          source.failedUntil = 0;
        }
      },
      (error: unknown) => {
        clearTimeout(timer);
        token.ended = true;
        if (this.sources.get(key) !== source) return;
        source.failedUntil =
          (this.options.clock ?? Date.now)() + (this.options.cacheMs ?? HISTORY_CACHE_MS);
        this.options.log?.warn("history_plugin_failed", {
          projectId: project.projectId,
          provider,
          code: errorCode(error),
        });
      },
    );
    const settle = () => {
      if (source.running === running) source.running = null;
    };
    source.running = running;
    running.then(settle, settle);
    return running;
  }

  /** A request's view of a source right now (call `ensure` first). */
  private view(project: HistoryProject, provider: string): SourceView {
    const source = this.sources.get(`${project.projectId}\u0000${provider}`);
    if (!source) return { merged: [], state: "failed" };
    const now = (this.options.clock ?? Date.now)();
    const list = source.merged ?? [];
    if (source.merged !== null && now < source.expiresAt) return { merged: list, state: "ok" };
    if (source.running) {
      return { merged: list, state: source.merged !== null ? "ok" : "loading" };
    }
    return { merged: list, state: now < source.failedUntil ? "failed" : "loading" };
  }

  private async pagePlugin(
    project: HistoryProject,
    provider: string,
    plugins: HistoryPlugins,
    token: ReadToken,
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
      if (token.ended) throw new Error("ended");
      const page = await plugins.list(provider, {
        projectRoot: project.rootPath,
        ...(cursor === undefined ? {} : { cursor }),
        limit: PLUGIN_PAGE,
      });
      if (token.ended) throw new Error("ended");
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
    if (project.owner != null) {
      // FB-83: compared as strings of that computer; its own ignored folders are applied there.
      if (!foreignIsUnder(item.cwd, project.rootPath)) return null;
    } else {
      // A path with `..` or `.` parts is no place the hub can compare: it is dropped.
      if (!isNormalized(item.cwd)) return null;
      if (!isUnder(item.cwd, project.rootPath)) return null;
      if (
        isInIgnoredFolder(relativeCwdOf(project.rootPath, item.cwd), project.ignoredFolders ?? [])
      ) {
        return null;
      }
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

  /** FB-101: the title the history list shows (the hub's own name first); one rule for the list and a located session. */
  private titleOf(entry: HistoryEntry, record: SessionRecord | undefined): string | null {
    return (
      record?.hubTitle ??
      entry.customTitle ??
      this.options.memoryTitle?.(entry.sessionId) ??
      record?.title ??
      entry.summary
    );
  }

  /** The hub join for this request (never cached): non-live items within `historyDays`. */
  private join(project: HistoryProject, merged: Merged[], now: number): SessionHistoryItem[] {
    const cutoff = now - this.options.historyMs;
    const items: Array<{ t: number; item: SessionHistoryItem }> = [];
    // With another history provider connected every item names its provider (an absent one is
    // read by the web as the first provider of the list); with the default provider alone the wire is unchanged.
    const named = (this.options.plugins?.providers().length ?? 0) > 0;
    const foreign = project.owner != null;
    const under = foreign ? foreignIsUnder : isUnder;
    for (const { entry, dir, provider, state } of merged) {
      const record = this.options.session(entry.sessionId);
      // Known to the hub under another project: it belongs to that project's history.
      if (record && record.projectId !== project.projectId) continue;
      // FB-90: a live session is listed only when removed (it has no other way back).
      if (record?.live && record.removedAt === null) continue;
      // A git worktree outside the root (`includeWorktrees`) is another place on disk: it is
      // neither listed nor opened here (AD-20), so the list matches what "Open" can read.
      if (entry.cwd !== null && !under(entry.cwd, project.rootPath)) continue;
      const t = Math.max(entry.lastModified, record?.lastActivityAt ?? Number.NEGATIVE_INFINITY);
      if (t < cutoff) continue;
      items.push({
        t,
        item: {
          sessionId: entry.sessionId,
          projectId: project.projectId,
          title: this.titleOf(entry, record),
          relativeCwd: record
            ? record.relativeCwd
            : foreign
              ? foreignRelativeCwd(project.rootPath, entry.cwd ?? dir)
              : relativeOf(project.rootPath, entry, dir),
          state: (record ? record.state : state) === "ended" ? "ended" : "asleep",
          removed: record ? record.removedAt !== null : false,
          ...(record?.live ? { live: true } : {}),
          lastActivityAt: toTime(t),
          createdAt: entry.createdAt === null ? null : toTime(entry.createdAt),
          origin: record ? record.origin : null,
          gitBranch: entry.gitBranch,
          ...(provider !== undefined
            ? { provider }
            : named && this.options.defaultProvider !== null
              ? { provider: this.options.defaultProvider }
              : {}),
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

/** The path is already in its normal form (a trailing separator aside). */
function isNormalized(path: string): boolean {
  const bare = (value: string) => (value.length > 1 ? value.replace(/\/+$/, "") : value);
  return bare(normalize(path)) === bare(path);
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
