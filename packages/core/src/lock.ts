import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

/** Name every agent-hub-core sets as `process.title`; `ps -o comm=` shows it. */
export const CORE_PROCESS_TITLE = "agent-hub-core";

/** `core.lock` contents. */
export interface LockInfo {
  pid: number;
  epoch: string;
  /** UTC ISO 8601 with milliseconds. */
  startedAt: string;
}

export interface LockProbes {
  /** True when a process with this PID exists. */
  isAlive(pid: number): boolean;
  /** `ps -o comm= -p <pid>`, trimmed; null when it cannot be read. */
  commandName(pid: number): string | null;
}

export const systemProbes: LockProbes = {
  isAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // EPERM: the process exists but belongs to someone else.
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  },
  commandName(pid) {
    try {
      const out = execFileSync("/bin/ps", ["-o", "comm=", "-p", String(pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 2000,
      });
      const name = out.trim();
      return name.length > 0 ? name : null;
    } catch {
      return null;
    }
  },
};

export type LockState =
  | { status: "free" }
  | { status: "stale"; lock: LockInfo | null }
  | { status: "held"; lock: LockInfo };

function parseLock(text: string): LockInfo | null {
  try {
    const value = JSON.parse(text) as Partial<LockInfo> | null;
    if (
      value &&
      Number.isInteger(value.pid) &&
      (value.pid as number) > 0 &&
      typeof value.epoch === "string" &&
      typeof value.startedAt === "string"
    ) {
      return { pid: value.pid as number, epoch: value.epoch, startedAt: value.startedAt };
    }
  } catch {
    // Unparseable lock: treated as stale.
  }
  return null;
}

export function readLock(path: string): LockInfo | null | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return parseLock(text);
}

/**
 * Another core holds the lock only when its PID is alive, is not this process, and runs
 * as `agent-hub-core`. Anything else (dead PID, reused PID, garbage) is stale.
 */
export function checkLock(
  path: string,
  probes: LockProbes = systemProbes,
  selfPid = process.pid,
): LockState {
  const lock = readLock(path);
  if (lock === undefined) return { status: "free" };
  if (lock === null || lock.pid === selfPid || !probes.isAlive(lock.pid)) {
    return { status: "stale", lock };
  }
  const name = probes.commandName(lock.pid);
  if (name !== null && basename(name) === CORE_PROCESS_TITLE) return { status: "held", lock };
  return { status: "stale", lock };
}

/** Atomically writes (or replaces) the lock: temp file in the same dir, then rename. */
export function writeLock(path: string, info: LockInfo): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(info)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

/** Removes the lock only while it is still ours (same PID and epoch). */
export function removeLock(path: string, own: Pick<LockInfo, "pid" | "epoch">): boolean {
  const lock = readLock(path);
  if (!lock || lock.pid !== own.pid || lock.epoch !== own.epoch) return false;
  try {
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}
