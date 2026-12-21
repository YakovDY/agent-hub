/**
 * FB-97: the folders inside one folder, for choosing a project's root. Folders only (a directory,
 * or a link whose target is one; files are never sent or counted), by name and path. Every file
 * call is async and the whole listing gives up after `listMs`; the core runs it in a child process
 * (`folders-child.ts`) because a file call that never returns keeps a thread of the process that
 * made it. The status of a folder comes from the same functions as
 * `projects.register` (`forbiddenRoot`, `rootRelation`). Pure over an injected probe; nothing is
 * cached, stored or logged here.
 */
import { readdir, realpath, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";
import {
  ErrorCodes,
  type FolderEntry,
  type FolderListing,
  type FolderStatus,
  isWindowsDrivePath,
} from "@agent-hub/contract";
import { isAbsoluteAnyOs, isFilesystemRoot } from "./paths.ts";
import { expandUserPath, forbiddenRoot, rootRelation } from "./projects.ts";

export const FOLDERS_MAX = 500;
export const FOLDERS_LIST_MS = 5_000;
export const FOLDERS_DRIVE_MS = 1_000;
export const FOLDERS_LINK_MS = 1_000;
/** Links resolved at once, so a folder of thousands of links does not open thousands of files. */
const LINK_BATCH = 64;

export interface FolderDirent {
  name: string;
  isDirectory: boolean;
  isSymbolicLink: boolean;
}

/** The file calls a listing may make (tests stub them). */
export interface FolderProbe {
  realpath(path: string): Promise<string>;
  isDirectory(path: string): Promise<boolean>;
  readdir(path: string): Promise<FolderDirent[]>;
}

export const fsFolderProbe: FolderProbe = {
  realpath: (path) => realpath(path, { encoding: "utf8" }),
  isDirectory: async (path) => (await stat(path)).isDirectory(),
  readdir: async (path) =>
    (await readdir(path, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
      isSymbolicLink: entry.isSymbolicLink(),
    })),
};

export type FolderFailure =
  | typeof ErrorCodes.badRequest
  | typeof ErrorCodes.pathNotFound
  | typeof ErrorCodes.pathNotDirectory
  | typeof ErrorCodes.pathNotReadable;

export interface FolderDeps {
  probe: FolderProbe;
  homeDir: string;
  /** `process.platform` in production; tests pass `win32` on macOS. */
  platform: string;
  /** The registered projects. */
  projects: readonly { rootPath: string; name: string }[];
  listMs?: number;
  driveMs?: number;
  linkMs?: number;
}

export type FolderResult =
  | { ok: true; listing: FolderListing }
  | { ok: false; code: FolderFailure };

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const byName = (a: { name: string }, b: { name: string }): number =>
  collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

const TIMED_OUT = Symbol("timed out");

/**
 * `work`, or `TIMED_OUT` after `ms`. The timer never keeps the process alive and the call that is
 * still pending is left to finish unnoticed (its late failure is swallowed).
 */
async function within<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  work.catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
    timer.unref();
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function errno(error: unknown): string {
  return (error as { code?: string } | null)?.code ?? "";
}

const DENIED = new Set(["EACCES", "EPERM"]);
const MISSING = new Set(["ENOENT", "ENOTDIR", "ELOOP", "ENAMETOOLONG"]);

/** The list of folders at `input` (home when undefined; the Windows drives when `""` on win32). */
export async function listFolders(
  input: string | undefined,
  deps: FolderDeps,
  hidden: boolean,
): Promise<FolderResult> {
  const windows = deps.platform === "win32";
  const pm = windows ? win32 : posix;
  const roots = deps.projects.map((p) => p.rootPath);
  const listMs = deps.listMs ?? FOLDERS_LIST_MS;
  const linkMs = deps.linkMs ?? FOLDERS_LINK_MS;

  const statusOf = (real: string, realHome: string): { status: FolderStatus; name?: string } => {
    if (isFilesystemRoot(real, deps.platform)) return { status: "root" };
    const forbidden = forbiddenRoot(real, deps.homeDir, realHome, deps.platform);
    if (forbidden !== null) return { status: forbidden };
    const relation = rootRelation(real, roots, deps.platform);
    if (relation === null) return { status: "ok" };
    if (relation.kind === "inside") return { status: "inside_project" };
    if (relation.kind === "contains") return { status: "contains_project" };
    const name = deps.projects.find((p) => p.rootPath === relation.root)?.name;
    return { status: "project", ...(name === undefined ? {} : { name }) };
  };

  const run = async (): Promise<FolderResult> => {
    if (windows && input === "") return drives(deps);
    const expanded = expandUserPath(input ?? deps.homeDir, deps.homeDir, deps.platform);
    if (
      windows
        ? !isAbsoluteAnyOs(expanded) || /^[\\/]{2}/.test(expanded)
        : !posix.isAbsolute(expanded)
    ) {
      return { ok: false, code: ErrorCodes.badRequest };
    }
    let real: string;
    try {
      real = await deps.probe.realpath(expanded);
      // A mapped network drive resolves to `\\srv\share\`, which is not a path the hub takes.
      if (windows && !isWindowsDrivePath(real))
        return { ok: false, code: ErrorCodes.pathNotReadable };
      if (!(await deps.probe.isDirectory(real))) {
        return { ok: false, code: ErrorCodes.pathNotDirectory };
      }
    } catch (error) {
      return { ok: false, code: failure(error) };
    }
    let realHome = deps.homeDir;
    try {
      realHome = await deps.probe.realpath(deps.homeDir);
    } catch {
      // An unresolvable home still forbids its literal path.
    }
    let dirents: FolderDirent[];
    try {
      dirents = await deps.probe.readdir(real);
    } catch (error) {
      return { ok: false, code: failure(error) };
    }
    const candidates = dirents
      .filter((d) => (d.isDirectory || d.isSymbolicLink) && (hidden || !d.name.startsWith(".")))
      .sort(byName);
    // A link counts when its target is a folder; its path is the target's real path.
    const entries: { name: string; path: string }[] = [];
    const resolved = new Map<FolderDirent, string | null>();
    const links = candidates.filter((d) => d.isSymbolicLink && !d.isDirectory);
    for (let i = 0; i < links.length; i += LINK_BATCH) {
      await Promise.all(
        links.slice(i, i + LINK_BATCH).map(async (link) => {
          // One link that never answers is skipped after `linkMs`, it does not hold the folder.
          const target = await within(resolveLink(deps, pm.join(real, link.name), windows), linkMs);
          resolved.set(link, target === TIMED_OUT ? null : target);
        }),
      );
    }
    for (const d of candidates) {
      const path = d.isDirectory ? pm.join(real, d.name) : resolved.get(d);
      if (path) entries.push({ name: d.name, path });
    }
    const folders: FolderEntry[] = entries.slice(0, FOLDERS_MAX).map((e) => {
      const { status, name } = statusOf(e.path, realHome);
      return {
        name: e.name,
        path: e.path,
        status,
        ...(name === undefined ? {} : { projectName: name }),
      };
    });
    const self = statusOf(real, realHome);
    const parent = pm.dirname(real);
    return {
      ok: true,
      listing: {
        path: real,
        status: self.status,
        ...(self.name === undefined ? {} : { projectName: self.name }),
        crumbs: crumbsOf(real, pm, windows),
        parent: parent !== real ? parent : windows ? "" : null,
        folders,
        truncated: entries.length > FOLDERS_MAX,
      },
    };
  };

  const result = await within(run(), listMs);
  return result === TIMED_OUT ? { ok: false, code: ErrorCodes.pathNotReadable } : result;
}

/** A link's real path when it is a folder (on Windows, one on a drive letter), else null. */
async function resolveLink(
  deps: FolderDeps,
  path: string,
  windows: boolean,
): Promise<string | null> {
  try {
    const target = await deps.probe.realpath(path);
    if (windows && !isWindowsDrivePath(target)) return null;
    return (await deps.probe.isDirectory(target)) ? target : null;
  } catch {
    return null;
  }
}

function failure(error: unknown): FolderFailure {
  const code = errno(error);
  if (DENIED.has(code)) return ErrorCodes.pathNotReadable;
  if (MISSING.has(code)) return ErrorCodes.pathNotFound;
  return ErrorCodes.pathNotReadable;
}

/** From the filesystem root (Windows: from the drives, `""`) down to `path`, itself included. */
function crumbsOf(
  path: string,
  pm: typeof posix | typeof win32,
  windows: boolean,
): FolderListing["crumbs"] {
  const root = pm.parse(path).root;
  const crumbs: FolderListing["crumbs"] = windows ? [{ name: "", path: "" }] : [];
  crumbs.push({ name: windows ? root.replace(/[\\/]+$/, "") : root, path: root });
  let current = root;
  for (const part of path.slice(root.length).split(/[\\/]/).filter(Boolean)) {
    current = pm.join(current, part);
    crumbs.push({ name: part, path: current });
  }
  return crumbs;
}

/** Windows: the letters whose root exists, each asked at most `driveMs`, all at once. */
async function drives(deps: FolderDeps): Promise<FolderResult> {
  const driveMs = deps.driveMs ?? FOLDERS_DRIVE_MS;
  const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i));
  const found = await Promise.all(
    letters.map(async (letter) => {
      const path = `${letter}:\\`;
      const ok = await within(resolveLink(deps, path, true), driveMs);
      return typeof ok === "string" ? { name: `${letter}:`, path, status: "root" as const } : null;
    }),
  );
  return {
    ok: true,
    listing: {
      path: "",
      status: "root",
      crumbs: [{ name: "", path: "" }],
      parent: null,
      folders: found.filter((d): d is NonNullable<typeof d> => d !== null),
      truncated: false,
    },
  };
}
