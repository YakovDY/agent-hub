/**
 * Process table per OS (FB-82 X5): `snapshot()` lists `{pid, ppid, cpuMs, elapsedMs}` rows.
 * darwin runs `ps -A -o pid=,ppid=,time=,etime=`; linux reads `/proc`; win32 asks one lazily
 * started, reused PowerShell child for a CIM query per request. Never throws: failures resolve
 * `{ok:false, code}`. Every OS branch takes injectable runners so tests need no real OS.
 */
import { execFile, spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { type OsKind, osKind, system32 } from "./os.ts";

export const PS_TIMEOUT_MS = 5000;
const PS_MAX_BUFFER = 8 * 1024 * 1024;
export const WIN_END_MARKER = "__AGENT_HUB_END__";
export const WIN_ERR_MARKER = "__AGENT_HUB_ERR__";

/** One process-table row. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  cpuMs: number;
  /** Elapsed time since the process started, ms; null when unknown. */
  elapsedMs: number | null;
}

export type SnapshotResult = { ok: true; rows: ProcessRow[] } | { ok: false; code: string };

export interface ProcessTable {
  snapshot(): Promise<SnapshotResult>;
  close(): void;
}

/** Raw `ps` outcome. */
export type PsResult = { ok: true; stdout: string } | { ok: false; code: string };

/**
 * A `ps` `time` value (`[d-][h:]m:s[.ff]`, e.g. `0:07.90`, `113:50.02`, `1:02:03.45`,
 * `2-01:00:00`) in milliseconds; null when it does not parse.
 */
export function parsePsTime(value: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const [, days, hours, minutes, seconds, fraction] = match;
  const ms = fraction === undefined ? 0 : Math.round(Number(`0.${fraction}`) * 1000);
  return (
    (((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 +
      Number(seconds)) *
      1000 +
    ms
  );
}

/**
 * Rows of `ps -A -o pid=,ppid=,time=,etime=` (`etime` is optional: three columns parse with a
 * null `elapsedMs`); lines that do not parse are skipped.
 */
export function parsePs(stdout: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of stdout.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length !== 3 && parts.length !== 4) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const cpuMs = parsePsTime(parts[2] ?? "");
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || cpuMs === null) continue;
    const elapsedMs = parts.length === 4 ? parsePsTime(parts[3] ?? "") : null;
    rows.push({ pid, ppid, cpuMs, elapsedMs });
  }
  return rows;
}

/** Runs `ps -A -o pid=,ppid=,time=,etime=` once, killed at `timeoutMs`. Never throws. */
export function runPs(timeoutMs = PS_TIMEOUT_MS): Promise<PsResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        "ps",
        ["-A", "-o", "pid=,ppid=,time=,etime="],
        {
          encoding: "utf8",
          timeout: timeoutMs,
          killSignal: "SIGKILL",
          maxBuffer: PS_MAX_BUFFER,
        },
        (error, stdout) => {
          if (!error) {
            resolve({ ok: true, stdout });
            return;
          }
          const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
          if (err.killed) resolve({ ok: false, code: "timeout" });
          else resolve({ ok: false, code: String(err.code ?? err.signal ?? "unknown") });
        },
      );
    } catch (error) {
      resolve({ ok: false, code: String((error as NodeJS.ErrnoException).code ?? "unknown") });
    }
  });
}

/**
 * One `/proc/<pid>/stat` line: the command name sits in parentheses and may hold spaces and
 * `)`, so fields are split after the last `)`. Null when it does not parse.
 */
export function parseProcStat(
  text: string,
  ticksPerSecond: number,
  uptimeMs: number,
): ProcessRow | null {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const pid = Number(text.slice(0, open).trim());
  const fields = text
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  const ppid = Number(fields[1]);
  const utime = Number(fields[11]);
  const stime = Number(fields[12]);
  const start = Number(fields[19]);
  if (![pid, ppid, utime, stime].every(Number.isInteger) || ticksPerSecond <= 0) return null;
  const cpuMs = Math.round(((utime + stime) * 1000) / ticksPerSecond);
  const elapsedMs = Number.isFinite(start)
    ? Math.max(0, Math.round(uptimeMs - (start * 1000) / ticksPerSecond))
    : null;
  return { pid, ppid, cpuMs, elapsedMs };
}

/** Helper lines `pid ppid cpuMs elapsedMs` (elapsed -1 = unknown); other lines are skipped. */
export function parseWinRows(lines: readonly string[]): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length !== 4) continue;
    const [pid, ppid, cpuMs, elapsed] = parts.map(Number) as [number, number, number, number];
    if (![pid, ppid, cpuMs, elapsed].every(Number.isFinite)) continue;
    rows.push({ pid, ppid, cpuMs, elapsedMs: elapsed < 0 ? null : elapsed });
  }
  return rows;
}

/** The PowerShell loop: one CIM query per input line, rows then an end marker. */
export const WIN_SCRIPT = `
$ErrorActionPreference = 'Stop'
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $now = Get-Date
    $sb = New-Object System.Text.StringBuilder
    foreach ($p in (Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,UserModeTime,KernelModeTime,CreationDate)) {
      $e = -1
      if ($p.CreationDate) { $e = [int64]($now - $p.CreationDate).TotalMilliseconds; if ($e -lt 0) { $e = 0 } }
      $cpu = [int64][math]::Floor(([decimal]$p.UserModeTime + [decimal]$p.KernelModeTime) / 10000)
      [void]$sb.Append("$($p.ProcessId) $($p.ParentProcessId) $cpu $e\`n")
    }
    [Console]::Out.Write($sb.ToString())
    [Console]::Out.WriteLine('${WIN_END_MARKER}')
  } catch {
    [Console]::Out.WriteLine('${WIN_ERR_MARKER}')
  }
  [Console]::Out.Flush()
}
`;

/** The minimal child shape the win32 table uses (a `ChildProcess` fits). */
export interface HelperProcess {
  stdin: {
    write(data: string): unknown;
    on(event: "error", listener: (error: unknown) => void): unknown;
  } | null;
  stdout: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null;
  kill(): unknown;
  on(event: "exit" | "error", listener: (...args: never[]) => void): unknown;
}

export function spawnPowerShell(): HelperProcess {
  const encoded = Buffer.from(WIN_SCRIPT, "utf16le").toString("base64");
  return spawn(
    system32("powershell.exe"),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      encoded,
    ],
    { stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
  ) as unknown as HelperProcess;
}

export interface ProcessTableOptions {
  platform?: string;
  /** darwin: runs `ps` (default: the real one). */
  runPs?: (timeoutMs: number) => Promise<PsResult>;
  /** linux: lists `/proc` entries. */
  readDir?: (path: string) => Promise<string[]>;
  /** linux: reads a text file. */
  readText?: (path: string) => Promise<string>;
  /** linux: `CLK_TCK` (default: `getconf CLK_TCK` once, 100 when it fails). */
  clockTicks?: () => Promise<number>;
  /** win32: starts the PowerShell helper. */
  spawnHelper?: () => HelperProcess;
  timeoutMs?: number;
}

function defaultClockTicks(): Promise<number> {
  return new Promise((resolve) => {
    try {
      execFile("getconf", ["CLK_TCK"], { encoding: "utf8", timeout: 2000 }, (error, stdout) => {
        const n = Number(String(stdout).trim());
        resolve(!error && Number.isInteger(n) && n > 0 ? n : 100);
      });
    } catch {
      resolve(100);
    }
  });
}

function errCode(error: unknown): string {
  return String((error as NodeJS.ErrnoException)?.code ?? "unknown");
}

function createDarwinTable(options: ProcessTableOptions): ProcessTable {
  const run = options.runPs ?? runPs;
  return {
    async snapshot() {
      try {
        const result = await run(options.timeoutMs ?? PS_TIMEOUT_MS);
        return result.ok ? { ok: true, rows: parsePs(result.stdout) } : result;
      } catch (error) {
        return { ok: false, code: errCode(error) };
      }
    },
    close() {},
  };
}

const PROC_READ_BATCH = 64;
const SKIPPED_PROC_ERRORS = new Set(["ENOENT", "ESRCH", "EACCES", "EPERM"]);

function createLinuxTable(options: ProcessTableOptions): ProcessTable {
  const readDir = options.readDir ?? ((p: string) => readdir(p));
  const readText = options.readText ?? ((p: string) => readFile(p, "utf8"));
  const getTicks = options.clockTicks ?? defaultClockTicks;
  let ticks: number | null = null;
  return {
    async snapshot() {
      try {
        ticks ??= await getTicks();
        const uptime = Number((await readText("/proc/uptime")).trim().split(/\s+/)[0]);
        if (!Number.isFinite(uptime)) return { ok: false, code: "bad_uptime" };
        const names = (await readDir("/proc")).filter((n) => /^\d+$/.test(n));
        const rows: ProcessRow[] = [];
        let failure: string | null = null;
        const readOne = async (name: string) => {
          try {
            const row = parseProcStat(
              await readText(`/proc/${name}/stat`),
              ticks as number,
              uptime * 1000,
            );
            if (row) rows.push(row);
          } catch (error) {
            // A vanished process, or one hidden from us (`hidepid`, sandboxes), is skipped;
            // EMFILE and the like fail the snapshot.
            const code = errCode(error);
            if (!SKIPPED_PROC_ERRORS.has(code)) failure ??= code;
          }
        };
        // Bounded parallel reads: one open file per read, never one per process at once.
        for (let i = 0; i < names.length; i += PROC_READ_BATCH) {
          await Promise.all(names.slice(i, i + PROC_READ_BATCH).map(readOne));
        }
        if (failure !== null) return { ok: false, code: failure };
        return { ok: true, rows };
      } catch (error) {
        return { ok: false, code: errCode(error) };
      }
    },
    close() {},
  };
}

interface Pending {
  resolve: (result: SnapshotResult) => void;
  lines: string[];
  timer: ReturnType<typeof setTimeout>;
}

function createWin32Table(options: ProcessTableOptions): ProcessTable {
  const spawnHelper = options.spawnHelper ?? spawnPowerShell;
  const timeoutMs = options.timeoutMs ?? PS_TIMEOUT_MS;
  let helper: HelperProcess | null = null;
  let buffer = "";
  let pending: Pending | null = null;
  let closed = false;
  let queue: Promise<unknown> = Promise.resolve();

  const dropHelper = () => {
    const current = helper;
    helper = null;
    buffer = "";
    if (current) {
      try {
        current.kill();
      } catch {
        // Already gone.
      }
    }
  };
  const settle = (result: SnapshotResult) => {
    const current = pending;
    if (!current) return;
    pending = null;
    clearTimeout(current.timer);
    current.resolve(result);
  };

  const start = (): HelperProcess => {
    const child = spawnHelper();
    helper = child;
    buffer = "";
    child.stdout?.on("data", (chunk) => {
      if (helper !== child) return;
      buffer += String(chunk);
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (pending) {
          if (line === WIN_END_MARKER) settle({ ok: true, rows: parseWinRows(pending.lines) });
          else if (line === WIN_ERR_MARKER) settle({ ok: false, code: "query_failed" });
          else pending.lines.push(line);
        }
        nl = buffer.indexOf("\n");
      }
    });
    child.stdin?.on("error", (error: unknown) => {
      if (helper !== child) return;
      dropHelper();
      settle({ ok: false, code: errCode(error) });
    });
    child.on("exit", ((code: number | null) => {
      if (helper !== child) return;
      helper = null;
      settle({ ok: false, code: `exit_${code ?? "signal"}` });
    }) as never);
    child.on("error", ((error: unknown) => {
      if (helper !== child) return;
      helper = null;
      settle({ ok: false, code: errCode(error) });
    }) as never);
    return child;
  };

  const request = (): Promise<SnapshotResult> =>
    new Promise((resolve) => {
      if (closed) {
        resolve({ ok: false, code: "closed" });
        return;
      }
      try {
        const child = helper ?? start();
        const timer = setTimeout(() => {
          dropHelper();
          settle({ ok: false, code: "timeout" });
        }, timeoutMs);
        pending = { resolve, lines: [], timer };
        if (!child.stdin) throw Object.assign(new Error("no stdin"), { code: "no_stdin" });
        child.stdin.write("\n");
      } catch (error) {
        const code = errCode(error);
        dropHelper();
        if (pending) settle({ ok: false, code });
        else resolve({ ok: false, code });
      }
    });

  return {
    snapshot() {
      const next = queue.then(request, request);
      queue = next;
      return next;
    },
    close() {
      closed = true;
      dropHelper();
      settle({ ok: false, code: "closed" });
    },
  };
}

/** The process table for `options.platform` (default: this process's OS). */
export function createProcessTable(options: ProcessTableOptions = {}): ProcessTable {
  const kind: OsKind = osKind(options.platform);
  if (kind === "darwin") return createDarwinTable(options);
  if (kind === "win32") return createWin32Table(options);
  return createLinuxTable(options);
}
