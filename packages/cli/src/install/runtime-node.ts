/**
 * FB-118: the service's own copy of node on macOS (bundle installs only). macOS ties a privacy
 * permission of a plain program to its resolved path, and `current/node/bin/node` resolves to
 * another version folder after each update. So the LaunchAgent runs a real copy at one fixed
 * path, `<install root>/runtime/agent-hub`; the session hosts inherit it from the core.
 */
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  type BundleLayout,
  bundleNodeRelative,
  realPathOf,
  VERSIONS_NAME,
} from "@agent-hub/platform/layout";
import type { ServiceKind } from "@agent-hub/platform/service";
import type { InstallContext } from "./context.ts";

const MODE = 0o755;

/** The bundle layout whose service runs the copy, or null: launchd and a bundle only. */
export function runtimeLayout(ctx: InstallContext, kind: ServiceKind): BundleLayout | null {
  return kind === "launchd" && ctx.layout.kind === "bundle" ? ctx.layout : null;
}

/** Whether `path` is a regular file (no link) with the content of `source`. */
function sameContent(path: string, source: string): boolean {
  try {
    const found = lstatSync(path);
    if (!found.isFile() || found.size !== lstatSync(source).size) return false;
    return readFileSync(path).equals(readFileSync(source));
  } catch {
    return false;
  }
}

/**
 * Puts a copy of the node at `source` in place at `dest`: a temp file beside it, then a rename,
 * so a process that runs the old file keeps it. A file that already has the content is not
 * replaced (its inode stays).
 */
export function placeRuntimeNode(source: string, dest: string): "copied" | "kept" {
  const real = realPathOf(source);
  if (sameContent(dest, real)) {
    chmodSync(dest, MODE);
    return "kept";
  }
  mkdirSync(dirname(dest), { recursive: true });
  const temp = `${dest}.${process.pid}.tmp`;
  try {
    rmSync(temp, { force: true });
    copyFileSync(real, temp, constants.COPYFILE_FICLONE);
    chmodSync(temp, MODE);
    renameSync(temp, dest);
  } finally {
    rmSync(temp, { force: true });
  }
  return "copied";
}

/**
 * For an update run, which may switch versions without running `install`: when the copy exists,
 * it follows the node of `version`. Without one (not macOS, or not installed yet) nothing is made.
 */
export function refreshRuntimeNode(layout: BundleLayout, version: string): void {
  if (!existsSync(layout.runtimeNode)) return;
  const source = join(layout.installRoot, VERSIONS_NAME, version, bundleNodeRelative());
  placeRuntimeNode(source, layout.runtimeNode);
}
