import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { createProcessLifecycle } from "@agent-hub/platform/lifecycle";

/** Name every agent-hub-core sets as `process.title`; `ps -o comm=` shows it. */
export const CORE_PROCESS_TITLE = "agent-hub-core";

/** `core.lock` contents. */
export interface LockInfo {
  pid: number;
  epoch: string;
  /** UTC ISO 8601 with milliseconds. */
  startedAt: string;
  /**
   * The process's start time (opaque, compared by equality only): a reused pid has another one.
   * Absent in a lock of the previous build, which is still recognised by its title.
   */
  startTime?: string;
}

export interface LockProbes {
  /** True when a process with this PID exists. */
  isAlive(pid: number): boolean;
  /** `ps -o comm= -p <pid>`, trimmed; null when it cannot be read (always null on win32). */
  commandName(pid: number): Promise<string | null> | string | null;
  /** The pid's start time (an opaque string); null when it cannot be read. */
  startTimeOf?(pid: number): Promise<string | null> | string | null;
  /** The OS the probes read; win32 has no process title. Default: this process's. */
  platform?: string;
}

const lifecycle = createProcessLifecycle();

export const systemProbes: LockProbes = {
  isAlive: (pid) => lifecycle.isAlive(pid),
  commandName: (pid) => lifecycle.commandNameOf(pid),
  startTimeOf: (pid) => lifecycle.startTimeOf(pid),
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
      const startTime =
        typeof value.startTime === "string" && value.startTime.length > 0
          ? { startTime: value.startTime }
          : {};
      return {
        pid: value.pid as number,
        epoch: value.epoch,
        startedAt: value.startedAt,
        ...startTime,
      };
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
 * Another core holds the lock only when its PID is alive, is not this process, and is the
 * process that wrote it: the recorded start time equals the PID's now. A lock without a start
 * time (previous build), or one whose start time cannot be read now, falls back to the
 * title rule (`agent-hub-core`); win32 has no title, so an unreadable start time counts as held.
 * Anything else (dead PID, reused PID, garbage) is stale.
 */
export async function checkLock(
  path: string,
  probes: LockProbes = systemProbes,
  selfPid = process.pid,
): Promise<LockState> {
  const lock = readLock(path);
  if (lock === undefined) return { status: "free" };
  if (lock === null || lock.pid === selfPid || !probes.isAlive(lock.pid)) {
    return { status: "stale", lock };
  }
  let now: string | null = null;
  if (lock.startTime !== undefined && probes.startTimeOf) {
    try {
      now = (await probes.startTimeOf(lock.pid)) ?? null;
    } catch {
      now = null;
    }
  }
  if (lock.startTime !== undefined && now !== null) {
    return now === lock.startTime ? { status: "held", lock } : { status: "stale", lock };
  }
  if (lock.startTime !== undefined && (probes.platform ?? process.platform) === "win32") {
    return { status: "held", lock };
  }
  let name: string | null = null;
  try {
    name = (await probes.commandName(lock.pid)) ?? null;
  } catch {
    name = null;
  }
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
