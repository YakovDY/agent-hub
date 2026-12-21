/**
 * Project registration rules (AD-34): root path resolution, overlap, palette pick, default
 * name. Resolving a path only `realpath`s and `stat`s it; nothing inside is read.
 */
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import {
  baseNameAnyOs,
  Color,
  ErrorCodes,
  isWindowsDrivePath,
  MAX_IGNORED_FOLDER_LENGTH,
  MAX_IGNORED_FOLDERS,
  PALETTE,
} from "@agent-hub/contract";
import { isAbsoluteAnyOs, isFilesystemRoot, nestedIn, samePath } from "./paths.ts";

export type PathRejection =
  | typeof ErrorCodes.pathNotFound
  | typeof ErrorCodes.pathNotDirectory
  | typeof ErrorCodes.pathForbidden
  | typeof ErrorCodes.pathAlreadyRegistered
  | typeof ErrorCodes.pathOverlaps;

/** The filesystem calls path resolution may make (tests can stub them). */
export interface PathProbe {
  realpath(path: string): string;
  isDirectory(path: string): boolean;
}

export const fsProbe: PathProbe = {
  realpath: (path) => realpathSync.native(path),
  isDirectory: (path) => statSync(path).isDirectory(),
};

/** `~` and `~/…` against `homeDir`; anything else unchanged. */
export function expandUserPath(
  input: string,
  homeDir: string,
  platform: string = process.platform,
): string {
  if (input === "~") return homeDir;
  if (input.startsWith("~/") || (platform === "win32" && input.startsWith("~\\"))) {
    return join(homeDir, input.slice(2));
  }
  return input;
}

/**
 * The realpath of an existing directory that may be a project root, or the rejection code:
 * missing or unreadable → `path_not_found`, not a directory → `path_not_directory`, `/` or
 * the home directory itself → `path_forbidden`.
 */
export function resolveProjectRoot(
  input: string,
  homeDir: string,
  probe: PathProbe = fsProbe,
  platform: string = process.platform,
): { ok: true; rootPath: string } | { ok: false; code: PathRejection } {
  const expanded = expandUserPath(input, homeDir, platform);
  if (!isAbsolute(expanded) && !(platform === "win32" && isAbsoluteAnyOs(expanded))) {
    return { ok: false, code: ErrorCodes.pathNotFound };
  }
  let rootPath: string;
  try {
    rootPath = probe.realpath(expanded);
  } catch {
    return { ok: false, code: ErrorCodes.pathNotFound };
  }
  try {
    if (!probe.isDirectory(rootPath)) return { ok: false, code: ErrorCodes.pathNotDirectory };
  } catch {
    return { ok: false, code: ErrorCodes.pathNotFound };
  }
  let realHome = homeDir;
  try {
    realHome = probe.realpath(homeDir);
  } catch {
    // An unresolvable home still forbids its literal path.
  }
  // A UNC or device root (directly or through a mapped drive) is not a path the contract accepts.
  if (platform === "win32" && !isAbsoluteAnyOs(rootPath)) {
    return { ok: false, code: ErrorCodes.pathForbidden };
  }
  if (forbiddenRoot(rootPath, homeDir, realHome, platform) !== null) {
    return { ok: false, code: ErrorCodes.pathForbidden };
  }
  return { ok: true, rootPath };
}

/** Why a resolved folder can never be a project root (`path_forbidden`): the filesystem root or home. */
export function forbiddenRoot(
  rootPath: string,
  homeDir: string,
  realHome: string,
  platform: string = process.platform,
): "root" | "home" | null {
  if (isFilesystemRoot(rootPath, platform)) return "root";
  if (samePath(rootPath, realHome, platform) || samePath(rootPath, homeDir, platform)) {
    return "home";
  }
  return null;
}

/** How `rootPath` stands to the registered roots: the same one, inside one, or above one. */
export function rootRelation(
  rootPath: string,
  roots: readonly string[],
  platform: string = process.platform,
): { kind: "same" | "inside" | "contains"; root: string } | null {
  const same = roots.find((root) => samePath(root, rootPath, platform));
  if (same !== undefined) return { kind: "same", root: same };
  for (const root of roots) {
    if (nestedIn(rootPath, root, platform)) return { kind: "inside", root };
    if (nestedIn(root, rootPath, platform)) return { kind: "contains", root };
  }
  return null;
}

/**
 * Against the registered roots: the same root → `path_already_registered`; inside or above
 * one → `path_overlaps`; otherwise null.
 */
export function rootConflict(
  rootPath: string,
  roots: readonly string[],
  platform: string = process.platform,
): PathRejection | null {
  const relation = rootRelation(rootPath, roots, platform);
  if (relation === null) return null;
  return relation.kind === "same" ? ErrorCodes.pathAlreadyRegistered : ErrorCodes.pathOverlaps;
}

/** The first unused palette index; when all are used, the least-used with the lowest index. */
export function pickPaletteIndex(usage: readonly number[]): number {
  let best = 0;
  for (let index = 0; index < PALETTE.length; index += 1) {
    const count = usage[index] ?? 0;
    if (count === 0) return index;
    if (count < (usage[best] ?? 0)) best = index;
  }
  return best;
}

/** Palette index of `color`, or null for a colour outside the palette. */
export function paletteIndexOf(color: string): number | null {
  const index = (PALETTE as readonly string[]).indexOf(color);
  return index >= 0 ? index : null;
}

/** Upper-case `#RRGGBB`. */
export function isColor(value: string): boolean {
  return Color.safeParse(value).success;
}

/** One ignored folder normalised, or null when invalid (see `normalizeIgnoredFolders`). */
export function normalizeIgnoredFolder(raw: string): string | null {
  const text = raw.trim();
  if (text === "" || text.length > MAX_IGNORED_FOLDER_LENGTH || text.includes("\0")) return null;
  if (text.startsWith("/") || text.startsWith("~") || /^[A-Za-z]:/.test(text)) return null;
  const parts: string[] = [];
  for (const part of text.replaceAll("\\", "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return null;
    parts.push(part);
  }
  return parts.length === 0 ? null : parts.join("/");
}

/**
 * FB-50: the normalised ignored-folder list, or null when any entry is invalid or the list is too
 * long. An entry is a relative subpath: no absolute path, no `..` segment, no NUL, 1 to 256
 * characters after trimming; `./` prefixes, repeated and trailing slashes go; duplicates collapse
 * (first spelling kept, order kept).
 */
export function normalizeIgnoredFolders(input: readonly string[]): string[] | null {
  const out: string[] = [];
  for (const raw of input) {
    const folder = normalizeIgnoredFolder(raw);
    if (folder === null) return null;
    if (!out.includes(folder)) out.push(folder);
  }
  return out.length > MAX_IGNORED_FOLDERS ? null : out;
}

export const PROJECT_NAME_MAX = 64;

/** The root's basename, cut to 64 characters without splitting a code point. */
export function defaultProjectName(rootPath: string): string {
  let name = "";
  // A Windows drive path keeps its name on a POSIX core too (a remote core's project, FB-83).
  const base = isWindowsDrivePath(rootPath) ? baseNameAnyOs(rootPath) : basename(rootPath);
  for (const char of base) {
    if (name.length + char.length > PROJECT_NAME_MAX) break;
    name += char;
  }
  return name;
}
