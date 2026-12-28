/**
 * Where the hub's code lives (FB-98 D1): a checkout (`<root>/packages/<name>`) or a bundle
 * (`<install root>/versions/<version>/node_modules/@agent-hub/<name>`, with a `bundle.json`
 * beside `node_modules`). A bundle records only stable paths, through `<install root>/current`:
 * the service, the hooks, the MCP entry and the `agent-hub` link never name a version folder,
 * so an update moves one pointer. Also the small functions the installer and the updater share:
 * the install root per OS, what `current` points to, switching it, and the versions on disk.
 */
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { osKind } from "./os.ts";
import { createPaths, envValue } from "./paths.ts";

/** The pointer's name inside the install root and the folder that holds the versions. */
export const CURRENT_NAME = "current";
export const VERSIONS_NAME = "versions";
/** FB-118: the folder of the install root that holds the service's own copy of node (macOS). */
export const RUNTIME_NAME = "runtime";
/** The copy's file name: what System Settings shows in its privacy lists. */
export const RUNTIME_NODE_NAME = "agent-hub";

export interface CheckoutLayout {
  kind: "checkout";
  /** The checkout's root: the folder that holds `packages` and `node_modules`. */
  root: string;
  /** `<root>/packages`. */
  packagesDir: string;
  version: null;
}

export interface BundleLayout {
  kind: "bundle";
  /** The real version folder `<install root>/versions/<version>`: the folder that holds `node_modules`. */
  root: string;
  /** `<root>/node_modules/@agent-hub`. */
  packagesDir: string;
  /** The bundle's own version, from its `bundle.json`. */
  version: string;
  installRoot: string;
  /** `<install root>/current`: what the service, the hooks and the MCP entry name. */
  current: string;
  /** `<current>/node_modules/@agent-hub`. */
  stablePackagesDir: string;
  /** The bundled node through `current`. */
  stableNode: string;
  /**
   * FB-118: `<install root>/runtime/agent-hub`, a real copy of the bundled node that the macOS
   * service runs. macOS ties a privacy permission of a plain program to its resolved path, so
   * this path never changes between versions.
   */
  runtimeNode: string;
}

export type Layout = CheckoutLayout | BundleLayout;

const VERSION_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
/** Whether `name` can be the name of a version folder. */
export function isVersionName(name: string): boolean {
  return VERSION_NAME.test(name);
}

const flavor = (platform: string | undefined) => (osKind(platform) === "win32" ? win32 : posix);

/** The `node` binary inside a bundle, relative to the version folder. */
export function bundleNodeRelative(platform?: string): string {
  return osKind(platform) === "win32"
    ? win32.join("node", "node.exe")
    : posix.join("node", "bin", "node");
}

function readBundleVersion(dir: string, p: typeof posix = posix): string | null {
  try {
    const raw = JSON.parse(readFileSync(p.join(dir, "bundle.json"), "utf8")) as {
      schema?: unknown;
      version?: unknown;
    };
    return raw.schema === 1 && typeof raw.version === "string" && VERSION_NAME.test(raw.version)
      ? raw.version
      : null;
  } catch {
    return null;
  }
}

/** The real path of `path`, or `path` itself when it cannot be resolved. */
export function realPathOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * The layout a module belongs to, from its own location (`import.meta.url` or a file path). A
 * bundle: an ancestor folder `<install root>/versions/<version>` with `node_modules` and a valid
 * `bundle.json` naming that version. Anything else is a checkout.
 */
export function detectLayout(from: string | URL, platform?: string): Layout {
  const p = flavor(platform);
  const file = realPathOf(
    typeof from === "string" && !from.startsWith("file:") ? from : fileURLToPath(from),
  );
  const start = p.dirname(file);
  for (let dir = start; ; ) {
    if (
      p.basename(p.dirname(dir)) === VERSIONS_NAME &&
      existsSync(p.join(dir, "node_modules")) &&
      readBundleVersion(dir, p) === p.basename(dir)
    ) {
      const installRoot = p.dirname(p.dirname(dir));
      const current = p.join(installRoot, CURRENT_NAME);
      const stablePackagesDir = p.join(current, "node_modules", "@agent-hub");
      return {
        kind: "bundle",
        root: dir,
        packagesDir: p.join(dir, "node_modules", "@agent-hub"),
        version: p.basename(dir),
        installRoot,
        current,
        stablePackagesDir,
        stableNode: p.join(current, bundleNodeRelative(platform)),
        runtimeNode: p.join(installRoot, RUNTIME_NAME, RUNTIME_NODE_NAME),
      };
    }
    const parent = p.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // `<root>/packages/<name>/{src,dist}/...`
  for (let dir = start; ; ) {
    if (p.basename(p.dirname(dir)) === "packages") {
      const root = p.dirname(p.dirname(dir));
      return { kind: "checkout", root, packagesDir: p.join(root, "packages"), version: null };
    }
    const parent = p.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { kind: "checkout", root: start, packagesDir: p.join(start, "packages"), version: null };
}

/**
 * The paths an installer records for this layout: the checkout's own, or `current`-based ones in
 * a bundle. `nodePath` is the running node in a checkout.
 */
export function recordedPaths(
  layout: Layout,
  runningNode: string,
): { repoRoot: string; packagesDir: string; nodePath: string } {
  return layout.kind === "bundle"
    ? {
        repoRoot: layout.current,
        packagesDir: layout.stablePackagesDir,
        nodePath: layout.stableNode,
      }
    : { repoRoot: layout.root, packagesDir: layout.packagesDir, nodePath: runningNode };
}

/** A path under the bundle's version folder, named through `current`; anything else as it is. */
export function stablePath(layout: Layout, path: string, platform?: string): string {
  if (layout.kind !== "bundle") return path;
  const p = flavor(platform);
  const rel = p.relative(layout.root, path);
  return rel === "" || rel.startsWith("..") || p.isAbsolute(rel)
    ? path
    : p.join(layout.current, rel);
}

export interface InstallRootDeps {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  homedir?: () => string;
}

/**
 * The install root: `~/.local/share/agent-hub` (macOS, Linux, WSL) or `%LOCALAPPDATA%\agent-hub`
 * (Windows). `AGENT_HUB_INSTALL_ROOT` moves it (tests); only an absolute path counts.
 */
export function installRoot(deps: InstallRootDeps = {}): string {
  const kind = osKind(deps.platform);
  const env = deps.env ?? process.env;
  const p = flavor(deps.platform);
  const override = envValue(env, "AGENT_HUB_INSTALL_ROOT", kind);
  if (override !== undefined && override !== "") {
    if (!p.isAbsolute(override)) throw new Error("AGENT_HUB_INSTALL_ROOT must be an absolute path");
    return p.resolve(override);
  }
  const home = createPaths({
    platform: deps.platform,
    env,
    ...(deps.homedir ? { homedir: deps.homedir } : {}),
  }).homeDir();
  if (kind === "win32") {
    const local = envValue(env, "LOCALAPPDATA", kind);
    return p.join(
      local && local.length > 0 ? local : p.join(home, "AppData", "Local"),
      "agent-hub",
    );
  }
  return p.join(home, ".local", "share", "agent-hub");
}

export interface CurrentTarget {
  /** The pointer's target as `readlink` gives it, made absolute. */
  target: string;
  /** The version folder's name. */
  version: string;
}

/** What `current` points to, or null when it is absent, not a link, or not into `versions/`. */
export function readCurrent(
  root: string,
  deps: { platform?: string; readlink?: (path: string) => string } = {},
): CurrentTarget | null {
  const p = flavor(deps.platform);
  let raw: string;
  try {
    raw = (deps.readlink ?? readlinkSync)(p.join(root, CURRENT_NAME));
  } catch {
    return null;
  }
  const target = p.resolve(root, raw.replace(/^\\\\\?\\/, ""));
  const same = (a: string, b: string) =>
    osKind(deps.platform) === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (!same(p.dirname(target), p.join(p.resolve(root), VERSIONS_NAME))) return null;
  return { target, version: p.basename(target) };
}

/** Why a bundle may not run `install` now, or null (a checkout always may). */
export function currentProblem(layout: Layout, platform?: string): string | null {
  if (layout.kind !== "bundle") return null;
  const now = readCurrent(layout.installRoot, platform === undefined ? {} : { platform });
  if (now?.version === layout.version) return null;
  return (
    `this is version ${layout.version} (${layout.root}), but ${layout.current} ` +
    `${now === null ? "does not point into versions/" : `points to version ${now.version}`}; ` +
    "switch it first (the installer does), then run install again"
  );
}

/** The file functions `switchCurrent` uses; tests inject recording ones. */
export interface LinkFs {
  symlink(target: string, path: string, type?: "junction"): void;
  rename(from: string, to: string): void;
  /** Removes a link (a junction too) without touching what it points to; absent is fine. */
  removeLink(path: string): void;
  /** Whether something (a link too, dangling or not) is at `path`. */
  lexists(path: string): boolean;
  isDir(path: string): boolean;
  /** Whether `path` is a link (a junction too). */
  isLink(path: string): boolean;
}

const realFs: LinkFs = {
  symlink: (target, path, type) => symlinkSync(target, path, type),
  rename: renameSync,
  removeLink(path) {
    try {
      unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      rmdirSync(path);
    }
  },
  lexists(path) {
    try {
      lstatSync(path);
      return true;
    } catch {
      return false;
    }
  },
  isDir: existsSync,
  isLink(path) {
    try {
      return lstatSync(path).isSymbolicLink();
    } catch {
      return false;
    }
  },
};

/**
 * Points `current` at `versions/<version>`, touching nothing else. POSIX: a new symlink renamed
 * over the old one in one step. Windows: a junction with an absolute target, two renames, and the
 * previous pointer put back when the second one fails.
 */
export function switchCurrent(
  root: string,
  version: string,
  deps: { platform?: string; fs?: Partial<LinkFs> } = {},
): void {
  if (!VERSION_NAME.test(version)) throw new Error(`"${version}" is not a version name`);
  const win = osKind(deps.platform) === "win32";
  const p = flavor(deps.platform);
  const fs: LinkFs = { ...realFs, ...deps.fs };
  const dir = p.join(root, VERSIONS_NAME, version);
  if (!fs.isDir(dir)) throw new Error(`${dir} does not exist`);
  const current = p.join(root, CURRENT_NAME);
  const previous = `${current}.prev`;
  const fresh = `${current}.new`;
  // An earlier switch that died between its two renames left the old pointer as `.prev`.
  if (win && !fs.lexists(current) && fs.lexists(previous)) fs.rename(previous, current);
  const hadCurrent = fs.lexists(current);
  if (hadCurrent && !fs.isLink(current)) {
    throw new Error(`${current} exists and is not a link; move it away first`);
  }
  fs.removeLink(fresh);
  if (!win) {
    fs.symlink(p.join(VERSIONS_NAME, version), fresh);
    try {
      fs.rename(fresh, current);
    } catch (error) {
      fs.removeLink(fresh);
      throw error;
    }
    return;
  }
  fs.removeLink(previous);
  fs.symlink(dir, fresh, "junction");
  try {
    if (hadCurrent) fs.rename(current, previous);
    try {
      fs.rename(fresh, current);
    } catch (error) {
      if (hadCurrent) fs.rename(previous, current);
      throw error;
    }
  } catch (error) {
    fs.removeLink(fresh);
    throw error;
  }
  // The switch is done: a leftover `.prev` is cleaned up next time, never an error now.
  if (hadCurrent) {
    try {
      fs.removeLink(previous);
    } catch {
      // best effort
    }
  }
}

/**
 * Removes the `current` pointer (not its target), only when it is ours: a link into `versions/`.
 * Returns whether it was removed.
 */
export function removeCurrent(root: string, platform?: string, fs: Partial<LinkFs> = {}): boolean {
  if (readCurrent(root, platform === undefined ? {} : { platform }) === null) return false;
  ({ ...realFs, ...fs }).removeLink(flavor(platform).join(root, CURRENT_NAME));
  return true;
}

/** The versions on disk (folders with a valid `bundle.json`), oldest first. */
export function listVersions(root: string, platform?: string): string[] {
  const p = flavor(platform);
  const dir = p.join(root, VERSIONS_NAME);
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && VERSION_NAME.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  return names
    .filter((name) => readBundleVersion(p.join(dir, name), p) === name)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}
