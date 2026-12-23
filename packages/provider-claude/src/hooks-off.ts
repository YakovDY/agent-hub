/**
 * The `hooks-off` notice (FB-107): the hub knows that it gets no hooks at all, so permissions and
 * live states do not reach it. Two causes, both also said by `agent-hub doctor` (`install.shim`):
 * the core could not make its hook channel, or the script that `agent-hub install` put in the
 * state dir is missing, not a file that can run, or not the hub's. (`no-hooks`, `hook-gap.ts`, is
 * the other rule: a session was seen working and sent nothing.)
 */
import { accessSync, constants, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeManifestOf } from "./setup/sources.ts";

/** How often the installed script is looked at, so the notice goes away by itself. */
export const HOOKS_OFF_CHECK_MS = 10_000;

/** A header that the hook script of every version sends, so its text names it as the hub's. */
const HUB_SCRIPT = "x-agent-hub-pid";

export interface InstalledScript {
  stateDir: string;
  /** `packages/hook-shim` of this version. */
  sources: string;
  /** win32 runs the Node script; everything else the `sh` one, which must be executable. */
  windows: boolean;
}

/** True when `agent-hub install` set this state dir up; a development or test home was never. */
function installed(stateDir: string): boolean {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(stateDir, "install-manifest.json"), "utf8"));
    return claudeManifestOf(raw as Record<string, unknown>) !== null;
  } catch {
    return false;
  }
}

function read(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

/**
 * Answers whether the installed hook script is unusable now; silent whenever that is not certain.
 * Called after the core put its own script in place, so another version's script that is there at
 * the call could not be replaced, and an older one cannot reach this core. One that comes later is
 * from an `agent-hub install` whose restart is still ahead (it waits for the MCP step first, and a
 * failed one leaves this core running): no alarm. The bytes of this version's script are read at
 * the call too, because a build of a checkout changes the sources under a running core.
 */
export function installedScriptCheck(script: InstalledScript): () => boolean {
  const name = script.windows ? "agent-hub-hook.mjs" : "agent-hub-hook";
  const source = join(script.sources, name);
  const atStart = read(source);
  const target = join(script.stateDir, "bin", name);
  const left = read(target);
  return () => {
    if (!installed(script.stateDir)) return false;
    try {
      if (!lstatSync(target).isFile()) return true;
      if (!script.windows) accessSync(target, constants.X_OK);
      const found = readFileSync(target);
      if (atStart?.equals(found)) return false;
      const now = read(source);
      // Sources that cannot be read are no evidence against the script.
      if (now === null || now.equals(found)) return false;
      return left?.equals(found) === true || !found.includes(HUB_SCRIPT);
    } catch (error) {
      // Not there, or not executable (POSIX). Anything else (Windows: a scanner or a replacement
      // holds the file for a moment; no free descriptor) says nothing about the script.
      const code = (error as NodeJS.ErrnoException).code;
      return code === "ENOENT" || code === "ENOTDIR" || (code === "EACCES" && !script.windows);
    }
  };
}

export interface HooksNotice {
  code: "hooks-off" | "no-hooks";
  tone: "warn";
  active: boolean;
}

/**
 * The two hook notices as one speaker: while the hub knows that it gets no hooks, `no-hooks`
 * would say the same thing a second time, so it is held back and returns when hooks work again.
 */
export function createHooksOffNotice(isOff: () => boolean, everyMs = HOOKS_OFF_CHECK_MS) {
  let emit: ((notice: HooksNotice) => void) | null = null;
  let timer: NodeJS.Timeout | null = null;
  let off = false;
  let gap = false;

  const check = (): void => {
    const now = isOff();
    if (now === off || emit === null) return;
    off = now;
    if (off && gap) emit({ code: "no-hooks", tone: "warn", active: false });
    emit({ code: "hooks-off", tone: "warn", active: off });
    if (!off && gap) emit({ code: "no-hooks", tone: "warn", active: true });
  };

  return {
    /** What the `no-hooks` rule says (`hook-gap.ts`). */
    gap(notice: { code: "no-hooks"; tone: "warn"; active: boolean }): void {
      gap = notice.active;
      if (!off) emit?.(notice);
    },
    start(next: (notice: HooksNotice) => void): void {
      emit = next;
      check();
      timer = setInterval(check, everyMs);
      timer.unref();
    },
    stop(): void {
      if (timer !== null) clearInterval(timer);
      timer = null;
      emit = null;
    },
  };
}
