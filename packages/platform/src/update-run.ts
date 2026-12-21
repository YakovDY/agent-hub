/**
 * FB-64 D4: the run of an update or a rollback, the engine of `agent-hub update-run`. It lives in
 * its own detached process (started with the new version's node, in its own process group like a
 * session host: launchd `AbandonProcessGroup`, systemd `KillMode=process`, a Task Scheduler task
 * that only supervises the core), because the core it replaces has to stop. One run at a time
 * (`update.lock`: pid and start time). Every wait has a limit. All outside work goes through
 * `RunDeps`, so every step and every failure is tested with injected parts.
 *
 * Steps (the record in `update.json` is written before each step's work): prepare (free space,
 * the new folder and its node; a copy of the store passes the new version's `--check-store`),
 * stop (the service manager; the core must really be gone), backup (the store copied),
 * switch (`current`), settings (`install --yes` of the new version, only when accepted), start,
 * watch (the new version answers within 30 s, the same epoch for 60 s, the providers are on).
 * Anything wrong after the stop is the way back: stop, `current` back, the store copy back when
 * the schema differs, the old settings, start, watch. The result is written with its reason.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleNodeRelative } from "./layout.ts";
import { spawnDetached } from "./lifecycle.ts";
import {
  editUpdateFile,
  readUpdateFile,
  type UpdateFile,
  type UpdateResult,
  type UpdateRun,
  type UpdateStep,
} from "./update-file.ts";

export interface RunTimes {
  /** How long the core gets to be really gone after the stop. */
  stopMs: number;
  /** The new version must answer `/api/meta` within this. */
  metaMs: number;
  /** ... and keep the same epoch for this. */
  holdMs: number;
  pollMs: number;
}

export const DEFAULT_RUN_TIMES: RunTimes = {
  stopMs: 30_000,
  metaMs: 30_000,
  holdMs: 60_000,
  pollMs: 500,
};

export interface RunDeps {
  stateDir: string;
  times: RunTimes;
  pid: number;
  now(): Date;
  sleep(ms: number): Promise<void>;
  /** The lock and the record carry the process start time (a pid may be reused). */
  startTimeOf(pid: number): Promise<string | null>;
  identify(record: {
    pid: number;
    startTime: string | null;
  }): Promise<"same" | "other" | "gone" | "unknown">;
  /** Where the store copies go and the store itself. */
  backupPath(from: string, to: string): string;
  /** The version `current` points to, or null. */
  currentVersion(): string | null;
  /** Step 1: free space, the folder valid, its node starts. A code (`space`, `files`, `node`) or null. */
  prepare(to: string): Promise<string | null>;
  /** Step 2: the new core opens a copy and migrates it: the schema, or a code (`migration`, …). */
  checkStore(to: string, copy: string): Promise<{ schema: number } | { code: string }>;
  stopCore(): Promise<boolean>;
  /** True when the core is really gone (no answer on the admin endpoint, its process ended). */
  coreGone(): Promise<boolean>;
  startCore(): Promise<boolean>;
  copyStore(dest: string): Promise<number>;
  storeSchema(): number | null;
  restoreStore(copy: string): void;
  removeFile(path: string): void;
  switchTo(version: string): void;
  /** `agent-hub install --yes` of `version` (its own CLI); true when it succeeded. */
  install(version: string): Promise<boolean>;
  meta(): Promise<{ coreVersion: string; epoch: string } | null>;
  providersOn(): Promise<boolean>;
  /** After a success: removes versions that are neither current nor previous nor in use. */
  prune(keep: readonly string[]): Promise<void>;
  log(line: string): void;
}

export interface RunOptions {
  kind: "update" | "rollback";
  from: string;
  to: string;
  acceptSettings: boolean;
  /** Rollback: the older store copy to restore when its schema differs from the live one. */
  restoreBackup?: { path: string; schema: number };
}

export type RunOutcome =
  | { status: "busy"; reason: "update_busy" }
  | { status: "none"; reason: null }
  | { status: "ok" | "rolled_back" | "failed"; reason: string | null; result: UpdateResult };

const lockPath = (stateDir: string): string => join(stateDir, "update.lock");

async function waitUntil(
  deps: RunDeps,
  ms: number,
  done: () => Promise<boolean>,
): Promise<boolean> {
  const end = deps.now().getTime() + ms;
  for (;;) {
    if (await done()) return true;
    if (deps.now().getTime() >= end) return false;
    await deps.sleep(deps.times.pollMs);
  }
}

/** Takes the lock, or says why not (a live holder). A stale lock (dead or reused pid) is replaced. */
async function acquire(deps: RunDeps): Promise<boolean> {
  const mine = JSON.stringify({ pid: deps.pid, startTime: await deps.startTimeOf(deps.pid) });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(lockPath(deps.stateDir), mine, { flag: "wx", mode: 0o600 });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    let holder: { pid?: unknown; startTime?: unknown } = {};
    try {
      holder = JSON.parse(readFileSync(lockPath(deps.stateDir), "utf8"));
    } catch {
      // unreadable: treated as stale below
    }
    const state =
      typeof holder.pid === "number"
        ? await deps.identify({
            pid: holder.pid,
            startTime: typeof holder.startTime === "string" ? holder.startTime : null,
          })
        : "gone";
    if (state === "same" || state === "unknown") return false;
    rmSync(lockPath(deps.stateDir), { force: true });
  }
  return false;
}

function release(deps: RunDeps): void {
  rmSync(lockPath(deps.stateDir), { force: true });
}

class Run {
  private readonly deps: RunDeps;
  readonly opts: RunOptions;

  constructor(deps: RunDeps, opts: RunOptions) {
    this.deps = deps;
    this.opts = opts;
  }

  private edit(change: (run: UpdateRun) => void): void {
    editUpdateFile(this.deps.stateDir, (file) => {
      if (file.run !== null) change(file.run);
      return file;
    });
  }

  async begin(): Promise<void> {
    const startTime = await this.deps.startTimeOf(this.deps.pid);
    const run: UpdateRun = {
      kind: this.opts.kind,
      from: this.opts.from,
      to: this.opts.to,
      step: "prepare",
      pid: this.deps.pid,
      pidStartedAt: startTime !== null && /^\d+$/.test(startTime) ? Number(startTime) : null,
      startedAt: this.deps.now().toISOString(),
      acceptSettings: this.opts.acceptSettings,
      backup: null,
    };
    editUpdateFile(this.deps.stateDir, (file) => ({ ...file, run }));
  }

  /** Takes over a record that a killed run left. */
  async adopt(): Promise<void> {
    const startTime = await this.deps.startTimeOf(this.deps.pid);
    this.edit((run) => {
      run.pid = this.deps.pid;
      run.pidStartedAt = startTime !== null && /^\d+$/.test(startTime) ? Number(startTime) : null;
    });
  }

  step(step: UpdateStep): void {
    this.deps.log(`step ${step}`);
    this.edit((run) => {
      run.step = step;
    });
  }

  backup(): { path: string; schema: number } | null {
    return readUpdateFile(this.deps.stateDir).run?.backup ?? null;
  }

  setBackup(backup: { path: string; schema: number }): void {
    this.edit((run) => {
      run.backup = backup;
    });
  }

  /** Writes the end of the run: the result, no run, and the list of copies a rollback can use. */
  finish(result: "ok" | "failed" | "rolled_back", reason: string | null): RunOutcome {
    const { opts, deps } = this;
    const record: UpdateResult = {
      at: deps.now().toISOString(),
      kind: opts.kind,
      from: opts.from,
      to: opts.to,
      result,
      reason,
    };
    const backup = this.backup();
    const doomed: string[] = [];
    editUpdateFile(deps.stateDir, (file): UpdateFile => {
      let backups = file.backups;
      if (result === "ok" && backup !== null) {
        const consumed = opts.restoreBackup?.path;
        backups = backups.filter((entry) => entry.path !== consumed);
        if (consumed !== undefined) doomed.push(consumed);
        backups = [
          { version: opts.from, path: backup.path, schema: backup.schema, at: record.at },
          ...backups,
        ];
        doomed.push(...backups.slice(2).map((entry) => entry.path));
        backups = backups.slice(0, 2);
      } else if (result === "rolled_back" && backup !== null) {
        doomed.push(backup.path);
      }
      return { ...file, run: null, last: record, backups };
    });
    for (const path of doomed) {
      try {
        deps.removeFile(path);
      } catch {
        // a leftover copy is harmless
      }
    }
    deps.log(`result ${result}${reason === null ? "" : ` ${reason}`}`);
    return { status: result, reason, result: record };
  }
}

/** The new version answers with its version, keeps its epoch, and its providers are on; else a code. */
async function watch(deps: RunDeps, version: string): Promise<string | null> {
  let epoch: string | null = null;
  const answered = await waitUntil(deps, deps.times.metaMs, async () => {
    const meta = await deps.meta();
    if (meta?.coreVersion !== version) return false;
    epoch = meta.epoch;
    return true;
  });
  if (!answered || epoch === null) return "health";
  const end = deps.now().getTime() + deps.times.holdMs;
  while (deps.now().getTime() < end) {
    await deps.sleep(deps.times.pollMs);
    const meta = await deps.meta();
    if (meta === null || meta.epoch !== epoch || meta.coreVersion !== version) return "unstable";
  }
  return (await deps.providersOn()) ? null : "providers";
}

/** The way back; its own failure is `failed` with the code `return`. */
async function giveBack(deps: RunDeps, run: Run, reason: string): Promise<RunOutcome> {
  const { opts } = run;
  run.step("return");
  try {
    await deps.stopCore();
    if (!(await waitUntil(deps, deps.times.stopMs, () => deps.coreGone()))) {
      // Still there: when it is the old version and nothing was switched, nothing was lost.
      const alive = await deps.meta();
      const untouched = alive?.coreVersion === opts.from && deps.currentVersion() === opts.from;
      return run.finish("failed", untouched ? reason : "return");
    }
    if (deps.currentVersion() !== opts.from) deps.switchTo(opts.from);
    const backup = run.backup();
    if (backup !== null && deps.storeSchema() !== backup.schema) deps.restoreStore(backup.path);
    if (opts.acceptSettings) {
      if (!(await deps.install(opts.from))) return run.finish("failed", "return");
    } else if (!(await deps.startCore())) {
      return run.finish("failed", "return");
    }
    if ((await watch(deps, opts.from)) !== null) return run.finish("failed", "return");
  } catch (error) {
    deps.log(`return failed: ${error instanceof Error ? error.message : String(error)}`);
    return run.finish("failed", "return");
  }
  return run.finish("rolled_back", reason);
}

async function forward(deps: RunDeps, run: Run): Promise<RunOutcome> {
  const { opts } = run;
  run.step("start");
  if ((await deps.meta())?.coreVersion !== opts.to && !(await deps.startCore())) {
    return giveBack(deps, run, "start");
  }
  run.step("watch");
  const problem = await watch(deps, opts.to);
  if (problem !== null) return giveBack(deps, run, problem);
  await deps.prune([opts.to, opts.from]);
  return run.finish("ok", null);
}

/** Runs an update or a rollback to its end. Refuses with `update_busy` while another run lives. */
export async function runUpdate(deps: RunDeps, opts: RunOptions): Promise<RunOutcome> {
  if (!(await acquire(deps))) return { status: "busy", reason: "update_busy" };
  try {
    const run = new Run(deps, opts);
    await run.begin();
    // 1. Prepare: nothing is changed until the stop, so a problem here only ends the run.
    const problem = await deps.prepare(opts.to);
    if (problem !== null) return run.finish("failed", problem);
    if (opts.kind === "update") {
      const copy = `${deps.backupPath(opts.from, opts.to)}.check`;
      try {
        await deps.copyStore(copy);
        const checked = await deps.checkStore(opts.to, copy);
        if ("code" in checked) return run.finish("failed", checked.code);
      } catch {
        return run.finish("failed", "migration");
      } finally {
        deps.removeFile(copy);
      }
    }
    // 2. Stop: the core must really be gone before the store is copied.
    run.step("stop");
    const stopped = await deps.stopCore();
    if (!stopped || !(await waitUntil(deps, deps.times.stopMs, () => deps.coreGone()))) {
      return giveBack(deps, run, "stop");
    }
    // 3. Backup.
    run.step("backup");
    const path = deps.backupPath(opts.from, opts.to);
    try {
      run.setBackup({ path, schema: await deps.copyStore(path) });
    } catch {
      return giveBack(deps, run, "backup");
    }
    // 4. Switch (a rollback also puts the older store back when its schema differs).
    run.step("switch");
    try {
      deps.switchTo(opts.to);
      if (opts.restoreBackup && deps.storeSchema() !== opts.restoreBackup.schema) {
        deps.restoreStore(opts.restoreBackup.path);
      }
    } catch {
      return giveBack(deps, run, "switch");
    }
    // 5. Settings: `install --yes` of the new version also starts the service.
    if (opts.acceptSettings) {
      run.step("settings");
      if (!(await deps.install(opts.to))) return giveBack(deps, run, "settings");
      run.step("start");
      run.step("watch");
      const wrong = await watch(deps, opts.to);
      if (wrong !== null) return giveBack(deps, run, wrong);
      await deps.prune([opts.to, opts.from]);
      return run.finish("ok", null);
    }
    return await forward(deps, run);
  } finally {
    release(deps);
  }
}

/** What a record that a killed run left says to do. */
export function resumeDecision(run: UpdateRun | null): "none" | "forward" | "return" {
  if (run === null) return "none";
  return run.step === "start" || run.step === "watch" ? "forward" : "return";
}

/**
 * Finishes a run that was killed on the way (called by `agent-hub update` and by the core at its
 * start): from `start` or `watch` the new version is only watched (and started when it is not
 * running); from any earlier step, or from the way back itself, it returns.
 */
export async function resumeRun(deps: RunDeps): Promise<RunOutcome> {
  const file = readUpdateFile(deps.stateDir);
  const decision = resumeDecision(file.run);
  const record = file.run;
  if (record === null || decision === "none") return { status: "none", reason: null };
  if (!(await acquire(deps))) return { status: "busy", reason: "update_busy" };
  try {
    const run = new Run(deps, {
      kind: record.kind,
      from: record.from,
      to: record.to,
      acceptSettings: record.acceptSettings,
    });
    await run.adopt();
    return decision === "forward"
      ? await forward(deps, run)
      : await giveBack(deps, run, "interrupted");
  } finally {
    release(deps);
  }
}

export interface StartRunOptions {
  /** The version whose own node and CLI run the process: the new one, or the current one for a rollback. */
  runWith: string;
  installRoot: string;
  from: string;
  to: string;
  rollback: boolean;
  acceptSettings: boolean;
  /** Finish a run that was killed instead of starting one. */
  resume?: boolean;
  env?: NodeJS.ProcessEnv;
}

/**
 * Starts `agent-hub update-run` detached (its own process group, no stdio), so that stopping the
 * core, whose service manager only kills the core itself, never takes the run down with it. The
 * caller (the core or the CLI) may exit at once.
 */
export async function startUpdateRun(options: StartRunOptions): Promise<void> {
  const folder = join(options.installRoot, "versions", options.runWith);
  const cli = join(folder, "node_modules", "@agent-hub", "cli", "bin", "agent-hub.mjs");
  const args = [
    cli,
    "update-run",
    ...(options.resume === true
      ? ["--resume"]
      : [
          `--from`,
          options.from,
          "--to",
          options.to,
          ...(options.rollback ? ["--rollback"] : []),
          ...(options.acceptSettings ? ["--accept-settings"] : []),
        ]),
  ];
  const child = spawnDetached(join(folder, bundleNodeRelative()), args, {
    stdio: "ignore",
    env: options.env ?? process.env,
  });
  await new Promise<void>((done, fail) => {
    child.once("error", fail);
    child.once("spawn", () => done());
  });
  child.unref();
}
