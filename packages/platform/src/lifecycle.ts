/**
 * Process lifecycle per OS (FB-82 X7): liveness, a start time as the identity of a pid (a bare
 * pid can be reused), the command name, killing a process tree and starting a detached child.
 * Never throws; every OS branch takes injectable runners so tests need no real OS.
 */
import { execFile, type SpawnOptions, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { type OsKind, osKind, system32 } from "./os.ts";

export const LIFECYCLE_TIMEOUT_MS = 5000;

/** `same` the recorded process, `other` a different one on that pid, `gone` dead, `unknown` cannot tell. */
export type Identity = "same" | "other" | "gone" | "unknown";

export type ExecResult = { ok: true; stdout: string } | { ok: false; code: string };

export interface ExecOptions {
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}

export interface KillOptions {
  /** win32: true once the root is known to have exited (nothing is killed then). */
  exited?: () => boolean;
}

export interface ProcessLifecycle {
  isAlive(pid: number): boolean;
  startTimeOf(pid: number): Promise<string | null>;
  identify(record: { pid: number; startTime?: string | null }): Promise<Identity>;
  commandNameOf(pid: number): Promise<string | null>;
  killTree(pid: number, signal: NodeJS.Signals, options?: KillOptions): Promise<boolean>;
  spawnDetached(
    command: string,
    args: readonly string[],
    options?: SpawnOptions,
  ): ReturnType<typeof spawn>;
}

export interface LifecycleDeps {
  platform?: string;
  /** `process.kill`. */
  kill?: (pid: number, signal: NodeJS.Signals | number) => void;
  /** Runs a program to completion. Never throws. */
  exec?: (file: string, args: readonly string[], options: ExecOptions) => Promise<ExecResult>;
  readText?: (path: string) => Promise<string>;
  spawn?: typeof spawn;
}

export function defaultExec(
  file: string,
  args: readonly string[],
  options: ExecOptions,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        file,
        [...args],
        {
          encoding: "utf8",
          timeout: options.timeoutMs,
          killSignal: "SIGKILL",
          windowsHide: true,
          ...(options.env ? { env: options.env } : {}),
        },
        (error, stdout) => {
          if (!error) {
            resolve({ ok: true, stdout });
            return;
          }
          const err = error as NodeJS.ErrnoException & { killed?: boolean };
          resolve({ ok: false, code: err.killed ? "timeout" : String(err.code ?? "unknown") });
        },
      );
    } catch (error) {
      resolve({ ok: false, code: String((error as NodeJS.ErrnoException).code ?? "unknown") });
    }
  });
}

/** A positive integer pid; 0 and below address process groups, not one process. */
export function validPid(pid: unknown): pid is number {
  return typeof pid === "number" && Number.isInteger(pid) && pid > 0;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `ps -o lstart=` under `LC_ALL=C TZ=UTC` (`Thu Dec 18 10:00:00 2026`) as an ISO second; null otherwise. */
export function parseLstart(text: string): string | null {
  const m = /^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(
    text.trim(),
  );
  if (!m) return null;
  const month = MONTHS.indexOf(m[1] as string);
  if (month < 0) return null;
  const ms = Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

/** Field 22 (`starttime`, clock ticks since boot) of a `/proc/<pid>/stat` line; null when it does not parse. */
export function parseProcStartTicks(text: string): string | null {
  const close = text.lastIndexOf(")");
  if (close < 0) return null;
  const fields = text
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  const ticks = fields[19];
  return ticks !== undefined && /^\d+$/.test(ticks) ? ticks : null;
}

export function createProcessLifecycle(deps: LifecycleDeps = {}): ProcessLifecycle {
  const kind: OsKind = osKind(deps.platform);
  const kill = deps.kill ?? ((pid, signal) => process.kill(pid, signal));
  const exec = deps.exec ?? defaultExec;
  const readText = deps.readText ?? ((p: string) => readFile(p, "utf8"));
  const doSpawn = deps.spawn ?? spawn;

  const isAlive = (pid: number): boolean => {
    if (!validPid(pid)) return false;
    try {
      kill(pid, 0);
      return true;
    } catch (error) {
      // EPERM: the process exists but belongs to someone else.
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  };

  const startTimeOf = async (pid: number): Promise<string | null> => {
    try {
      if (!validPid(pid)) return null;
      if (kind === "darwin") {
        const out = await exec("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
          timeoutMs: LIFECYCLE_TIMEOUT_MS,
          env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
        });
        return out.ok ? parseLstart(out.stdout) : null;
      }
      if (kind === "linux") {
        const boot = (await readText("/proc/sys/kernel/random/boot_id")).trim();
        const ticks = parseProcStartTicks(await readText(`/proc/${pid}/stat`));
        return boot.length > 0 && ticks !== null ? `${boot}:${ticks}` : null;
      }
      const out = await exec(
        system32("powershell.exe"),
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-Process -Id ${pid}).StartTime.ToFileTimeUtc()`,
        ],
        { timeoutMs: LIFECYCLE_TIMEOUT_MS },
      );
      if (!out.ok) return null;
      const text = out.stdout.trim();
      return /^\d+$/.test(text) ? text : null;
    } catch {
      return null;
    }
  };

  const identify = async (record: {
    pid: number;
    startTime?: string | null;
  }): Promise<Identity> => {
    if (!isAlive(record.pid)) return "gone";
    if (typeof record.startTime !== "string" || record.startTime.length === 0) return "unknown";
    const now = await startTimeOf(record.pid);
    if (now === null) return isAlive(record.pid) ? "unknown" : "gone";
    return now === record.startTime ? "same" : "other";
  };

  const commandNameOf = async (pid: number): Promise<string | null> => {
    try {
      if (!validPid(pid) || kind === "win32") return null;
      const out = await exec(
        kind === "darwin" ? "/bin/ps" : "ps",
        ["-o", "comm=", "-p", String(pid)],
        { timeoutMs: 2000 },
      );
      if (!out.ok) return null;
      const name = out.stdout.trim();
      return name.length > 0 ? name : null;
    } catch {
      return null;
    }
  };

  const killTree = async (
    pid: number,
    signal: NodeJS.Signals,
    options: KillOptions = {},
  ): Promise<boolean> => {
    // pid 1 is refused too: it is never a child of ours and `-1` addresses every process.
    if (!validPid(pid) || pid === 1) return false;
    if (kind !== "win32") {
      try {
        kill(-pid, signal);
        return true;
      } catch {
        return false;
      }
    }
    try {
      if (options.exited?.()) return false;
      const args = ["/PID", String(pid), "/T", ...(signal === "SIGKILL" ? ["/F"] : [])];
      const out = await exec(system32("taskkill.exe"), args, { timeoutMs: LIFECYCLE_TIMEOUT_MS });
      return out.ok;
    } catch {
      return false;
    }
  };

  const spawnDetached = (command: string, args: readonly string[], options: SpawnOptions = {}) =>
    doSpawn(command, [...args], { ...options, detached: true, windowsHide: true });

  return { isAlive, startTimeOf, identify, commandNameOf, killTree, spawnDetached };
}

const real = createProcessLifecycle();

export const isAlive = (pid: number): boolean => real.isAlive(pid);
export const startTimeOf = (pid: number): Promise<string | null> => real.startTimeOf(pid);
export const identify = (record: { pid: number; startTime?: string | null }): Promise<Identity> =>
  real.identify(record);
export const commandNameOf = (pid: number): Promise<string | null> => real.commandNameOf(pid);
export const killTree = (
  pid: number,
  signal: NodeJS.Signals,
  options?: KillOptions,
): Promise<boolean> => real.killTree(pid, signal, options);
export const spawnDetached = (command: string, args: readonly string[], options?: SpawnOptions) =>
  real.spawnDetached(command, args, options);
