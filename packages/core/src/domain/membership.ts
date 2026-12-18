/**
 * Membership (AD-34, arch-epic "Membership"): a session belongs to the one registered root its
 * first observed `cwd` equals or lies under. Roots cannot nest, so at most one matches; a `cwd`
 * under no root (or, defensively, under two) is not admitted. Resolving a `cwd` only
 * `realpath`s it; nothing inside is read.
 */
import { realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { isIgnoredByAny } from "@agent-hub/contract";
import { isUnder, relativeForDisplay } from "./paths.ts";

export { isUnder };

export interface Root {
  projectId: string;
  /** realpath of the project root. */
  rootPath: string;
  /** FB-50: normalised relative subfolders whose sessions are not admitted; none when absent. */
  ignoredFolders?: readonly string[];
  /** FB-50: ms asleep before the auto-sweep removes a session; null never; absent never. */
  sleepSweepMs?: number | null;
}

/**
 * FB-50: true when the session's `relativeCwd` equals or lies under an ignored folder. FB-66:
 * an entry may carry `*` / `**` glob segments (`matchesIgnoredFolder`).
 */
export function isInIgnoredFolder(
  relativeCwd: string,
  ignored: readonly string[],
  platform: string = process.platform,
): boolean {
  if (relativeCwd === "" || ignored.length === 0) return false;
  // win32: relative paths are already `/`-separated (`relativeCwdOf`); folder names compare
  // case-insensitively there, as the filesystem does.
  if (platform === "win32") {
    const rel = relativeCwd.replaceAll("\\", "/").toLowerCase();
    return isIgnoredByAny(
      rel,
      ignored.map((entry) => entry.toLowerCase()),
    );
  }
  return isIgnoredByAny(relativeCwd.split(sep).join("/"), ignored);
}

export interface Admitted {
  projectId: string;
  /** realpath of the session's `cwd`. */
  cwd: string;
  /** `cwd` relative to the root; `""` at the root. */
  relativeCwd: string;
}

/** `cwd` relative to `rootPath` (`""` at the root). */
export function relativeCwdOf(rootPath: string, cwd: string): string {
  return relativeForDisplay(relative(rootPath, cwd));
}

export interface MembershipOptions {
  realpath?: (path: string) => string;
  /** Cached `cwd` strings; the oldest is dropped beyond this. */
  maxCache?: number;
}

export const MEMBERSHIP_CACHE_MAX = 512;

export class Membership {
  private readonly realpath: (path: string) => string;
  private readonly maxCache: number;
  /** realpath per raw `cwd` string (the only place a foreign `cwd` may live, AD-4). */
  private readonly cache = new Map<string, string>();

  constructor(options: MembershipOptions = {}) {
    this.realpath = options.realpath ?? ((path) => realpathSync.native(path));
    this.maxCache = options.maxCache ?? MEMBERSHIP_CACHE_MAX;
  }

  /** The realpath of `cwd`, cached per string; a path that cannot be resolved is normalised. */
  resolveCwd(cwd: string): string {
    const cached = this.cache.get(cwd);
    if (cached !== undefined) return cached;
    let real: string;
    try {
      real = this.realpath(cwd);
    } catch {
      // Gone or unreadable: compare the normalised string, and look again next time.
      return resolve(cwd);
    }
    if (this.cache.size >= this.maxCache) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
    this.cache.set(cwd, real);
    return real;
  }

  /**
   * The project `cwd` belongs to, or null when it is under no root (or under two), or (FB-50)
   * inside one of the project's ignored folders. `honorIgnored: false` skips the last rule, for
   * a session the hub launched or hosts (the user chose it).
   */
  admit(cwd: string, roots: readonly Root[], honorIgnored = true): Admitted | null {
    if (roots.length === 0) return null;
    const real = this.resolveCwd(cwd);
    let match: Root | null = null;
    for (const root of roots) {
      if (!isUnder(real, root.rootPath)) continue;
      if (match) return null;
      match = root;
    }
    if (!match) return null;
    const relativeCwd = relativeCwdOf(match.rootPath, real);
    if (honorIgnored && isInIgnoredFolder(relativeCwd, match.ignoredFolders ?? [])) return null;
    return { projectId: match.projectId, cwd: real, relativeCwd };
  }

  /** Cached entries (tests). */
  get cacheSize(): number {
    return this.cache.size;
  }
}
