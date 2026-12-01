/**
 * Fixture filter (C15, AD-36): of a raw `claude agents --json` array, keep only rows whose
 * `cwd` lies under agent-hub's own `sandbox/`, with that prefix replaced by `$SANDBOX` in every
 * string. A row from any other folder is dropped here and written nowhere.
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isUnder } from "./support/paths.ts";

export const SANDBOX_TOKEN = "$SANDBOX";

function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Replaces each of `roots` (longest first) by `$SANDBOX` in every string of `value`. */
function replacePrefix(value: unknown, roots: readonly string[]): unknown {
  if (typeof value === "string") {
    return roots.reduce((text, root) => text.split(root).join(SANDBOX_TOKEN), value);
  }
  if (Array.isArray(value)) return value.map((item) => replacePrefix(item, roots));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, replacePrefix(item, roots)]),
    );
  }
  return value;
}

/** The sandbox rows of `raw` (anything not an array gives none), prefix replaced. */
export function filterFixtureRows(
  raw: unknown,
  sandboxRoot: string,
  realpath: (path: string) => string = realOrResolved,
): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  const root = realpath(sandboxRoot);
  // The realpath and the given spelling (e.g. /private/var and /var on macOS).
  const spellings = [...new Set([root, resolve(sandboxRoot)])].sort((a, b) => b.length - a.length);
  const kept: Array<Record<string, unknown>> = [];
  for (const row of raw) {
    if (row === null || typeof row !== "object" || Array.isArray(row)) continue;
    const cwd = (row as Record<string, unknown>).cwd;
    if (typeof cwd !== "string") continue;
    const real = realpath(cwd);
    if (!isUnder(real, root)) continue;
    const copy = replacePrefix({ ...row, cwd: real }, spellings) as Record<string, unknown>;
    kept.push(copy);
  }
  return kept;
}

/** Writes filtered rows as pretty JSON, creating the directory. */
export function writeFixture(path: string, rows: ReadonlyArray<Record<string, unknown>>): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(rows, null, 2)}\n`);
}
