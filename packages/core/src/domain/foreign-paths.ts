/**
 * FB-83 (AD-119): the only reading of a path of another computer, as a string. It never touches
 * the disk and never uses the path rules of this OS: a Windows drive path (either separator, any
 * case) and a POSIX path are told apart by the string itself. A machine's path must never be
 * handed to `node:path`, `node:fs` or a comparison with a path of this computer.
 */
import { isWindowsDrivePath } from "@agent-hub/contract";

function partsOf(path: string, windows: boolean): string[] {
  return path.split(windows ? /[\\/]+/ : /\/+/).filter((part, index) => part !== "" || index === 0);
}

/** `cwd`'s parts below `root`, or null when it is not the root or under it. */
function below(root: string, cwd: string): string[] | null {
  const windows = isWindowsDrivePath(root);
  if (windows !== isWindowsDrivePath(cwd)) return null;
  const outer = partsOf(root, windows);
  const inner = partsOf(cwd, windows);
  const same = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (inner.length < outer.length) return null;
  if (!outer.every((part, index) => same(part, inner[index] ?? ""))) return null;
  const rest = inner.slice(outer.length);
  return rest.some((part) => part === "." || part === "..") ? null : rest;
}

/** `cwd` is `root` or lies under it, by the other computer's spelling. */
export function foreignIsUnder(cwd: string, root: string): boolean {
  return below(root, cwd) !== null;
}

/** `cwd` relative to `root` with `/`; `""` at the root and for a `cwd` outside it. */
export function foreignRelativeCwd(root: string, cwd: string): string {
  return below(root, cwd)?.join("/") ?? "";
}

/** The last folder name of a path of another computer. */
export function foreignBaseName(path: string): string {
  return partsOf(path, isWindowsDrivePath(path)).filter(Boolean).at(-1) ?? path;
}
