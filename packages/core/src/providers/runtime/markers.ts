/**
 * FB-49 (AD-111): whether a registered project's root holds one of a provider's
 * `projectMarkers`. The hub's own check of the root, like its realpath: `lstat` of root-relative
 * names and, for a one-level glob, one `readdir` of the root (names only). No file is opened or
 * read, nothing is recursive, and nothing (names included) is logged or stored. The answer is
 * memory only, refreshed on `projects.set`, when the plugin comes on, or when older than 10 min.
 */
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isAbsoluteAnyOs } from "../../domain/paths.ts";

export const MARKER_MAX_AGE_MS = 10 * 60_000;

export interface MarkerProject {
  projectId: string;
  root: string;
}

export interface MarkerMatcherOptions {
  projects: () => readonly MarkerProject[];
  /** The provider's `projectMarkers`; undefined or empty: never a match. */
  markers: (provider: string) => readonly string[] | undefined;
  now?: () => number;
  /** Injectable for tests; default `lstatSync` reduced to existence. */
  exists?: (path: string) => boolean;
  /** Injectable for tests; default `readdirSync` of names, [] on any failure. */
  names?: (dir: string) => string[];
  /** Injectable for tests; default `process.platform`. */
  platform?: string;
}

function defaultExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function defaultNames(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function globToRegExp(glob: string): RegExp {
  const source = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${source}$`);
}

export class MarkerMatcher {
  private readonly cache = new Map<string, { match: boolean; at: number }>();
  private readonly options: MarkerMatcherOptions;
  private readonly now: () => number;
  private readonly exists: (path: string) => boolean;
  private readonly names: (dir: string) => string[];
  private readonly separators: RegExp;
  private readonly win: boolean;

  constructor(options: MarkerMatcherOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.exists = options.exists ?? defaultExists;
    this.names = options.names ?? defaultNames;
    // A marker is `/`-separated; on win32 a backslash is a separator too.
    this.win = (options.platform ?? process.platform) === "win32";
    this.separators = this.win ? /[\\/]/ : /\//;
  }

  /** True when the project's root holds one of the provider's markers; false for an unknown project. */
  matches(projectId: string, provider: string): boolean {
    const key = `${projectId}\u0000${provider}`;
    const cached = this.cache.get(key);
    const at = this.now();
    if (cached && at - cached.at <= MARKER_MAX_AGE_MS) return cached.match;
    const project = this.options.projects().find((candidate) => candidate.projectId === projectId);
    const markers = this.options.markers(provider);
    const match = project && markers ? this.scan(project.root, markers) : false;
    this.cache.set(key, { match, at });
    return match;
  }

  /** Projects changed (`projects.set`): every answer is asked again. */
  invalidate(): void {
    this.cache.clear();
  }

  /** The plugin came on: its answers are asked again. */
  invalidateProvider(provider: string): void {
    const suffix = `\u0000${provider}`;
    for (const key of this.cache.keys()) if (key.endsWith(suffix)) this.cache.delete(key);
  }

  private scan(root: string, markers: readonly string[]): boolean {
    let listing: string[] | null = null;
    for (const marker of markers) {
      if (
        (this.win ? isAbsoluteAnyOs(marker) : marker.startsWith("/")) ||
        marker.split(this.separators).includes("..")
      )
        continue;
      if (/[*?]/.test(marker)) {
        // One level only: a glob naming a directory separator never matches.
        if (this.separators.test(marker)) continue;
        listing ??= this.names(root);
        const pattern = globToRegExp(marker);
        if (listing.some((name) => pattern.test(name))) return true;
      } else if (this.exists(join(root, marker))) {
        return true;
      }
    }
    return false;
  }
}
