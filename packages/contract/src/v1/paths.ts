/**
 * Paths of any OS (FB-82 X6). Pure string code, usable in the browser bundle: no `node:*`.
 * `@agent-hub/platform/paths` keeps the same `isAbsoluteAnyOs` for the Node side (it may import
 * nothing but node built-ins); a core test pins the two to the same answers.
 *
 * Absolute means a POSIX `/…` path or a Windows drive path `X:\…` / `X:/…`. UNC (`\\server\share`),
 * device (`\\?\…`) and drive-relative (`C:foo`) paths are refused on purpose: they need their own
 * realpath, case and root rules that nothing in the hub handles yet, and the check can be widened
 * later without breaking a plugin, never narrowed.
 */
import { z } from "zod";

const ABSOLUTE_ANY_OS = /^(?:\/|[A-Za-z]:[\\/])/;

/** True for `/a`, `C:\a`, `c:/a`; false for UNC, `\\?\` paths, drive-relative `C:a` and relative paths. */
export function isAbsoluteAnyOs(path: string): boolean {
  return ABSOLUTE_ANY_OS.test(path);
}

/** True for a Windows drive path (`C:\a`, `c:/a`); such a path may use either separator. */
export function isWindowsDrivePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path);
}

/**
 * The last non-empty segment of a path. A Windows drive path splits on both separators; any other
 * string splits on `/` only (a backslash is a legal file name character on POSIX).
 */
export function baseNameAnyOs(path: string): string {
  const parts = (isWindowsDrivePath(path) ? path.split(/[\\/]/) : path.split("/")).filter(Boolean);
  const last = parts.at(-1) ?? "";
  return isWindowsDrivePath(path) && parts.length === 1 && /^[A-Za-z]:$/.test(last) ? "" : last;
}

/**
 * Zod schema of an absolute path of any OS. The JSON Schema carries the pattern, so a plugin in
 * another language checks the same rule. Chain `.max(n)` as before.
 */
export const absolutePath = () =>
  z.string().regex(ABSOLUTE_ANY_OS, "must be an absolute path (POSIX or a Windows drive path)");
