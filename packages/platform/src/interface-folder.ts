/**
 * FB-106: the rules of the folder that holds a user's own interface (`interfaceDir`), shared by
 * the core (which serves it at `/own/` without sign-in) and the CLI (which sets it). Nothing
 * outside the folder may leave through it, and a source folder or a folder that holds the home,
 * the hub's state or its install is never accepted. The problem texts name no path.
 */
import { accessSync, constants, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";
import type { Layout } from "./layout.ts";
import { osKind } from "./os.ts";
import { createPaths } from "./paths.ts";

/** The `config.json` key. */
export const INTERFACE_DIR_KEY = "interfaceDir";

export interface InterfaceDirValue {
  /** Absolute path, or null: none. */
  dir: string | null;
  /** Why a written value means none; null when there is nothing wrong with it. */
  problem: string | null;
}

/** Reads the `interfaceDir` value: a string, `~` expanded, absolute; anything else means none. */
export function parseInterfaceDir(
  raw: unknown,
  deps: { platform?: string; env?: NodeJS.ProcessEnv } = {},
): InterfaceDirValue {
  if (raw === undefined || raw === null) return { dir: null, problem: null };
  if (typeof raw !== "string") return { dir: null, problem: "the value is not a string" };
  if (raw.includes("\0")) return { dir: null, problem: "the path is not absolute" };
  const win = osKind(deps.platform) === "win32";
  const expanded = createPaths(deps).expandHome(raw);
  // Windows: a drive or a share; `\ui` and `C:ui` depend on where the core happens to run.
  const absolute = win ? /^([A-Za-z]:[\\/]|[\\/]{2})/.test(expanded) : expanded.startsWith("/");
  if (!absolute) return { dir: null, problem: "the path is not absolute" };
  return { dir: (win ? win32 : posix).normalize(expanded), problem: null };
}

/** The folders an interface folder may not be, nor contain. */
export interface InterfaceGuards {
  homeDir: string;
  /** The hub's state folder; a folder inside it is refused too (token, database, backups). */
  stateDir: string;
  /** The checkout, or a bundle's install root. */
  installDir: string;
  /** The install is a release's: an update replaces it, so a folder inside it is refused too. */
  installReplaced?: boolean;
}

export type InterfaceCheck =
  | {
      ok: true;
      /** The folder's real path. */
      root: string;
    }
  | { ok: false; problem: string };

const p = process.platform === "win32" ? win32 : posix;

/** The same entry on disk, however it is spelled (case, links, a second mount path). */
function sameEntry(a: string, b: string): boolean {
  if (createPaths().samePath(a, b)) return true;
  try {
    const x = statSync(a, { bigint: true });
    const y = statSync(b, { bigint: true });
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false;
  }
}

function realOrResolved(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return p.resolve(path);
  }
}

/** Whether `child` is `parent` or lies under it. */
function contains(parent: string, child: string): boolean {
  for (let dir = realOrResolved(child); ; ) {
    if (sameEntry(dir, parent)) return true;
    const up = p.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The real path of a file the folder may give out: a regular file whose real path stays inside
 * `root` (itself a real path) and has no part that starts with a dot. Judged on the real path, so
 * a link, or a Windows short name of a dot file, gains nothing. Null otherwise.
 */
export function interfaceFile(root: string, segments: readonly string[]): string | null {
  try {
    const real = realpathSync.native(p.join(root, ...segments));
    const inside = p.relative(root, real);
    if (inside === "" || p.isAbsolute(inside)) return null;
    if (inside.split(p.sep).some((part) => part.startsWith("."))) return null;
    return statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

/** Why the folder at `root` (a real path) is in a place no interface may be; null when it is not. */
function placeProblem(root: string, guards: InterfaceGuards): string | null {
  if (p.dirname(root) === root) return "it is the disk root";
  if (contains(root, guards.homeDir)) return "it is the home folder or contains it";
  if (contains(root, guards.stateDir) || contains(guards.stateDir, root)) {
    return "it holds the hub's own state or lies inside it";
  }
  if (contains(root, guards.installDir)) return "it is the hub's install or contains it";
  if (guards.installReplaced && contains(guards.installDir, root)) {
    return "it lies inside the hub's install, which every update replaces";
  }
  return null;
}

/**
 * Whether the start kit can be written into `dir` (absolute): a folder that is empty or not there
 * yet, in a place where an interface may be. `root` is its real path.
 */
export function checkNewInterfaceFolder(dir: string, guards: InterfaceGuards): InterfaceCheck {
  const no = (problem: string): InterfaceCheck => ({ ok: false, problem });
  // The real path of what exists of it; the rest is made later.
  const missing: string[] = [];
  let at = p.resolve(dir);
  while (!exists(at)) {
    missing.unshift(p.basename(at));
    const up = p.dirname(at);
    if (up === at) return no("the disk or share does not exist");
    at = up;
  }
  let root: string;
  try {
    const real = realpathSync.native(at);
    if (!statSync(real).isDirectory()) {
      return no(missing.length === 0 ? "it is not a folder" : "a part of the path is not a folder");
    }
    root = p.join(real, ...missing);
  } catch {
    return no("a part of the path cannot be read or is a link to nothing");
  }
  const place = placeProblem(root, guards);
  if (place !== null) return no(place);
  if (missing.length === 0) {
    try {
      if (readdirSync(root).length > 0) return no("it is not empty");
    } catch {
      return no("the folder cannot be read");
    }
  }
  return { ok: true, root };
}

/** Whether `dir` (absolute) can be served as an interface now. */
export function checkInterfaceFolder(dir: string, guards: InterfaceGuards): InterfaceCheck {
  const no = (problem: string): InterfaceCheck => ({ ok: false, problem });
  let root: string;
  try {
    root = realpathSync.native(dir);
    if (!statSync(root).isDirectory()) return no("it is not a folder");
  } catch {
    return no("the folder does not exist or cannot be read");
  }
  const place = placeProblem(root, guards);
  if (place !== null) return no(place);
  if (["package.json", ".git", "node_modules"].some((name) => exists(p.join(root, name)))) {
    return no(
      "it holds package.json, .git or node_modules: this is the source; " +
        "give the built folder, for example dist",
    );
  }
  const index = interfaceFile(root, ["index.html"]);
  try {
    if (index === null) return no("it has no readable index.html");
    accessSync(index, constants.R_OK);
  } catch {
    return no("it has no readable index.html");
  }
  return { ok: true, root };
}

/** What the guards say about the install of a layout. */
export function installGuardsOf(
  layout: Layout,
): Required<Pick<InterfaceGuards, "installDir" | "installReplaced">> {
  return layout.kind === "bundle"
    ? { installDir: layout.installRoot, installReplaced: true }
    : { installDir: layout.root, installReplaced: false };
}
