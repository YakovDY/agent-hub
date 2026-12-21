/**
 * Path comparison for the core (FB-82 X6). On macOS and Linux every answer is the byte-for-byte
 * string rule the core used before (case-sensitive, no normalisation, the native separator), so
 * nothing changes there. On win32 the comparison goes through `@agent-hub/platform/paths`:
 * case-insensitive, either separator, trailing separators ignored.
 */

import { sep, win32 } from "node:path";
import { createPaths, isAbsoluteAnyOs } from "@agent-hub/platform/paths";

const isWin = (platform: string | undefined): boolean => (platform ?? process.platform) === "win32";

/** True when `path` equals `root` or lies under it. */
export function isUnder(path: string, root: string, platform?: string): boolean {
  if (isWin(platform)) return createPaths({ platform: "win32" }).isUnder(path, root);
  if (path === root) return true;
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return path.startsWith(prefix);
}

/** True when both name the same folder or file. */
export function samePath(a: string, b: string, platform?: string): boolean {
  if (isWin(platform)) return createPaths({ platform: "win32" }).samePath(a, b);
  return a === b;
}

/** The registered-root conflict test of `rootConflict`: `a` is above `b` or `b` above `a`. */
export function nests(a: string, b: string, platform?: string): boolean {
  return nestedIn(a, b, platform) || nestedIn(b, a, platform);
}

/** `a` lies under `b` (`nests` in one direction). */
export function nestedIn(a: string, b: string, platform?: string): boolean {
  return isWin(platform) ? isUnder(a, b, platform) : a.startsWith(`${b}/`);
}

/** The filesystem root: `/` or a bare drive (`C:\`, `C:`). */
export function isFilesystemRoot(path: string, platform?: string): boolean {
  if (isWin(platform)) return /^[A-Za-z]:[\\/]*$/.test(path) || win32.parse(path).root === path;
  return path === "/";
}

/** `relative(root, path)` with `/` separators on win32; unchanged elsewhere. */
export function relativeForDisplay(relativePath: string, platform?: string): string {
  return isWin(platform) ? relativePath.replaceAll("\\", "/") : relativePath;
}

export { isAbsoluteAnyOs };
