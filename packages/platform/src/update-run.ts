/**
 * FB-64 D4: the run of an update or a rollback, the engine of `agent-hub update-run`. It lives in
 * its own detached process (started with the new version's node, in its own process group like a
 * session host: launchd `AbandonProcessGroup`, systemd `KillMode=process`, a Task Scheduler task
 * that only supervises the core), because the core it replaces has to stop. One run at a time
 * (`update.lock`: pid and start time). Every wait has a limit. All outside work goes through
 * `RunDeps`, so every step and every failure is tested with injected parts.
 *
 * Steps (the record in `update.json` is written before each step's work): prepare (the service
 * can start the core again (FB-112), free space, the new folder and its node; a copy of the store passes the new version's `--check-store`),
 * stop (the service manager; the core must really be gone), backup (the store copied),
 * switch (`current`), settings (`install --yes` of the new version, only when accepted), start,
 * watch (the new version answers within 150 s, the same epoch for 60 s, the providers are on;
 * monotonic time, a sleep restarts the count, a few missed answers are allowed). Anything wrong
 * after the stop is the way back: stop, `current` back, the store copy back when the schema
 * differs, the old settings (a failure there is reported, never stops the rest), start, watch.
 * The way back always reaches the start. The result is written with its reason.
 * FB-112: a resumed run stops no core that could not be started again. It closes the record
 * there and then, leaves the running version running (`current` names it) and restores nothing.
 */
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleNodeRelative } from "./layout.ts";
import { spawnDetached } from "./lifecycle.ts";
import {
  editUpdateFile,
  isRunAlive,
  readUpdateFile,
  type UpdateFile,
  type UpdateResult,
  type UpdateRun,
  type UpdateStep,
} from "./update-file.ts";
import { type RestoreResult, UpdateStoreError } from "./update-store.ts";

export interface RunTimes {
  /** How long the core gets to be really gone after the stop (systemd's own stop may take 90 s). */
  stopMs: number;
  /** The new version must give its first answer within this (a live migration is in it). */
  metaMs: number;
  /** ... and keep the same epoch for this. */
  holdMs: number;
  pollMs: number;
  /** A pause between two polls longer than this is a sleep or a stall: the count starts again. */
  gapMs: number;
  /** Missed answers beyond `MISSED_ANSWERS` fail only when they have lasted this long. */
  backMs: number;
}

export const DEFAULT_RUN_TIMES: RunTimes = {
  stopMs: 120_000,
  metaMs: 150_000,
  holdMs: 60_000,
  pollMs: 500,
  gapMs: 10_000,
  backMs: 20_000,
};

/** Answers that may be missed in a row while the new version is watched. */
export const MISSED_ANSWERS = 5;

export interface RunDeps {
  stateDir: string;
  times: RunTimes;
  pid: number;
  /** The wall clock: for the records, and (with `mono`) to see a sleep or a clock change. */
  now(): Date;
  /** A monotonic clock in ms (`performance.now()`): every wait is measured with it. */
  mono(): number;
  sleep(ms: number): Promise<void>;
  /** The lock and the record carry the process start time (a pid may be reused). */
  startTimeOf(pid: number): Promise<string | null>;
  identify(record: {
    pid: number;
    startTime?: string | null;
  }): Promise<"same" | "other" | "gone" | "unknown">;
  /** Where the store copies go and the store itself. */
  backupPath(from: string, to: string): string;
  /** The version `current` points to, or null. */
  currentVersion(): string | null;
  /**
   * Step 1: free space, the new folder valid and its node starts, and the same for `back` (the
   * version to return to). A code (`space`, `files`, `node`) or null.
   */
  prepare(to: string, back: string): Promise<string | null>;
  /** FB-112: why the service manager certainly could not start the core again, or null. */
  startProblem(): Promise<{ kind: string; why: string; fix: string } | null>;
  /** `agent-hub install --dry-run` of `version` (the settings step would pass its preflight). */
  dryRun(version: string): Promise<boolean>;
  /** Step 2: the new core opens a copy and migrates it: the schema, or a code (`migration`, …). */
  checkStore(to: string, copy: string): Promise<{ schema: number } | { code: string }>;
  stopCore(): Promise<boolean>;
  /** True when the core is really gone (no answer on the admin endpoint, its process ended). */
  coreGone(): Promise<boolean>;
  startCore(): Promise<boolean>;
  copyStore(dest: string): Promise<number>;
  storeSchema(): number | null;
  /** `known`: the devices of the restore that made the live store (`update-store.ts`). */
  restoreStore(copy: string, known: readonly string[] | null): RestoreResult;
  /** True when a restore died between moving the WAL aside and the rename (`-wal.replaced`). */
  walLeft(): boolean;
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
  /** A killed run's record is there: only `--resume` continues it. */
  | { status: "refused"; reason: "interrupted" }
  | { status: "none"; reason: null }
  | { status: "ok" | "rolled_back" | "failed"; reason: string | null; result: UpdateResult };

const lockPath = (stateDir: string): string => join(stateDir, "update.lock");

async function waitUntil(
  deps: RunDeps,
  ms: number,
  done: () => Promise<boolean>,
): Promise<boolean> {
  const end = deps.mono() + ms;
  for (;;) {
    if (await done()) return true;
    if (deps.mono() >= end) return false;
    await deps.sleep(deps.times.pollMs);
  }
}

function olderThanAnHour(at: unknown): boolean {
  const time = typeof at === "string" ? Date.parse(at) : Number.NaN;
  return Number.isFinite(time) && Date.now() - time > 3_600_000;
}

function tryCreate(path: string, content: string): boolean {
  try {
    writeFileSync(path, content, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return false;
  }
}

/** True when the lock's holder is a live process (or cannot be told). */
async function holderLives(deps: RunDeps, path: string): Promise<boolean> {
  let holder: { pid?: unknown; startTime?: unknown; at?: unknown } = {};
  try {
    holder = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // unreadable: treated as stale
  }
  if (typeof holder.pid !== "number") return false;
  const state = await deps.identify({
    pid: holder.pid,
    startTime: typeof holder.startTime === "string" ? holder.startTime : null,
  });
  if (state === "unknown" && holder.startTime == null && olderThanAnHour(holder.at)) return false;
  return state === "same" || state === "unknown";
}

/**
 * Takes the lock, or says why not (a live holder). A stale lock (dead or reused pid) is replaced
 * under a second exclusive file, `update.lock.takeover`, so that two starts cannot both remove
 * it and both create their own; that guard itself is taken over after 30 s.
 */
async function acquire(deps: RunDeps): Promise<boolean> {
  const path = lockPath(deps.stateDir);
  const mine = JSON.stringify({
    pid: deps.pid,
    startTime: await deps.startTimeOf(deps.pid),
    at: deps.now().toISOString(),
  });
  if (tryCreate(path, mine)) return true;
  if (await holderLives(deps, path)) return false;
  const guard = `${path}.takeover`;
  if (!tryCreate(guard, String(deps.pid))) {
    let age = 0;
    try {
      age = Date.now() - statSync(guard).mtimeMs;
    } catch {
      // gone already
    }
    if (age < 30_000) return false;
    rmSync(guard, { force: true });
    if (!tryCreate(guard, String(deps.pid))) return false;
  }
  try {
    if (await holderLives(deps, path)) return false;
    rmSync(path, { force: true });
    return tryCreate(path, mine);
  } finally {
    rmSync(guard, { force: true });
  }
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

  /** The record of the copy, kept here too: a failing write of `update.json` loses nothing. */
  private memBackup: { path: string; schema: number } | null = null;
  private memRestored: string[] | null = null;
  private memUnchecked = false;
  private resumed = false;

  private edit(change: (run: UpdateRun) => void): void {
    editUpdateFile(this.deps.stateDir, (file) => {
      if (file.run !== null) change(file.run);
      return file;
    });
  }

  /** After the stop a record that cannot be written never stops a run: it is only logged. */
  private editSoft(change: (run: UpdateRun) => void): void {
    try {
      this.edit(change);
    } catch (error) {
      this.deps.log(
        `record not written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async begin(): Promise<void> {
    const startTime = await this.deps.startTimeOf(this.deps.pid);
    const run: UpdateRun = {
      kind: this.opts.kind,
      from: this.opts.from,
      to: this.opts.to,
      step: "prepare",
      pid: this.deps.pid,
      pidStartedAt: startTime,
      startedAt: this.deps.now().toISOString(),
      acceptSettings: this.opts.acceptSettings,
      backup: null,
    };
    editUpdateFile(this.deps.stateDir, (file) => ({ ...file, run }));
  }

  /** Takes over a record that a killed run left. */
  async adopt(): Promise<void> {
    this.resumed = true;
    const startTime = await this.deps.startTimeOf(this.deps.pid);
    this.editSoft((run) => {
      run.pid = this.deps.pid;
      run.pidStartedAt = startTime;
    });
  }

  /** True for a run that was killed and is being finished. */
  isResumed(): boolean {
    return this.resumed;
  }

  step(step: UpdateStep): void {
    this.deps.log(`step ${step}`);
    this.editSoft((run) => {
      run.step = step;
    });
  }

  backup(): { path: string; schema: number } | null {
    return this.memBackup ?? readUpdateFile(this.deps.stateDir).run?.backup ?? null;
  }

  setBackup(backup: { path: string; schema: number }): void {
    this.memBackup = backup;
    this.editSoft((run) => {
      run.backup = backup;
    });
  }

  /** The devices of the older store that this rollback put in place; null when it put none. */
  restored(): string[] | null {
    return this.memRestored ?? readUpdateFile(this.deps.stateDir).run?.restored ?? null;
  }

  setRestored(devices: string[]): void {
    this.memRestored = devices;
    this.editSoft((run) => {
      run.restored = devices;
    });
  }

  /** FB-107: kept in the run's record, so that a resumed run still says it at its end. */
  setDevicesUnchecked(): void {
    this.memUnchecked = true;
    this.editSoft((run) => {
      run.devicesUnchecked = true;
    });
  }

  /** The store of before this run is back whole: nothing of an older copy is left in it. */
  clearDevicesUnchecked(): void {
    if (!this.devicesUnchecked()) return;
    this.memUnchecked = false;
    this.editSoft((run) => {
      delete run.devicesUnchecked;
    });
  }

  /** True when a killed run was already on its way back (`adopt` keeps its step). */
  returning(): boolean {
    return readUpdateFile(this.deps.stateDir).run?.step === "return";
  }

  private devicesUnchecked(): boolean {
    return this.memUnchecked || readUpdateFile(this.deps.stateDir).run?.devicesUnchecked === true;
  }

  /** Writes the end of the run: the result, no run, and the list of copies a rollback can use. */
  finish(
    result: "ok" | "failed" | "rolled_back",
    reason: string | null,
    settings: UpdateResult["settings"] = null,
    /** FB-112. `keepCopy`: the new version stays, so the copy remains something to go back to. */
    more: { hint?: string; running?: string; keepCopy?: boolean } = {},
  ): RunOutcome {
    const { opts, deps } = this;
    const record: UpdateResult = {
      at: deps.now().toISOString(),
      kind: opts.kind,
      from: opts.from,
      to: opts.to,
      result,
      reason,
      ...(settings === null ? {} : { settings }),
      ...(more.hint === undefined ? {} : { hint: more.hint }),
      ...(more.running === undefined ? {} : { running: more.running }),
      ...(this.devicesUnchecked() ? { devicesUnchecked: true as const } : {}),
    };
    const backup = this.backup();
    const doomed: string[] = [];
    try {
      editUpdateFile(deps.stateDir, (file): UpdateFile => {
        let backups = file.backups;
        if ((result === "ok" || more.keepCopy === true) && backup !== null) {
          const consumed = opts.restoreBackup?.path;
          backups = backups.filter(
            (entry) =>
              entry.path !== consumed &&
              entry.path !== backup.path &&
              !(more.keepCopy === true && entry.version === opts.to),
          );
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
    } catch (error) {
      // The run's work is done: a record that cannot be written is logged; no copy is removed.
      doomed.length = 0;
      deps.log(`result not written: ${error instanceof Error ? error.message : String(error)}`);
    }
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

/**
 * The new version gives its first answer (`metaMs`), then keeps one epoch for `holdMs`, and its
 * required providers are on; else a code. Time is the monotonic clock. A pause between two polls
 * much longer than the poll (a sleeping Mac, a stalled loop, a clock jump) restarts the count.
 * Up to `MISSED_ANSWERS` answers may be missed in a row (more only when they last `backMs`); one
 * change of epoch is a restart and is allowed, the second is a crash loop.
 */
async function watch(deps: RunDeps, version: string): Promise<string | null> {
  const { times } = deps;
  let epoch: string | null = null;
  let changes = 0;
  let misses = 0;
  let firstMiss = 0;
  let start = deps.mono();
  let lastMono = start;
  let lastWall = deps.now().getTime();
  for (;;) {
    const mono = deps.mono();
    const wall = deps.now().getTime();
    if (Math.max(mono - lastMono, wall - lastWall) > times.gapMs) {
      start = mono;
      misses = 0;
    }
    lastMono = mono;
    lastWall = wall;
    const meta = await deps.meta();
    if (epoch === null) {
      if (meta?.coreVersion === version) {
        epoch = meta.epoch;
        start = deps.mono();
      } else if (deps.mono() - start >= times.metaMs) {
        return "health";
      }
    } else {
      if (meta === null) {
        if (misses === 0) firstMiss = deps.mono();
        misses += 1;
        if (misses > MISSED_ANSWERS && deps.mono() - firstMiss >= times.backMs) return "unstable";
      } else {
        misses = 0;
        if (meta.coreVersion !== version) return "unstable";
        if (meta.epoch !== epoch) {
          changes += 1;
          if (changes >= 2) return "unstable";
          epoch = meta.epoch;
          start = deps.mono();
        }
      }
      if (misses === 0 && deps.mono() - start >= times.holdMs) break;
    }
    await deps.sleep(times.pollMs);
  }
  return (await deps.providersOn()) ? null : "providers";
}

/** How long the old core is tried to be started again, and the pause between two tries. */
const START_RETRY_MS = 30_000;
const START_PAUSE_MS = 5_000;

/**
 * Starts the old core, again for at least `START_RETRY_MS` until it answers. A false answer of
 * the service tool is ignored (launchd's bootstrap fails on a job that is loaded already); the
 * watch that follows decides.
 */
async function startOld(deps: RunDeps): Promise<void> {
  const end = deps.mono() + START_RETRY_MS;
  for (;;) {
    try {
      await deps.startCore();
    } catch (error) {
      deps.log(`start failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if ((await deps.meta()) !== null || deps.mono() >= end) return;
    await deps.sleep(START_PAUSE_MS);
  }
}

/** FB-112: the service manager's "no" in words, or null when the run may stop the core. */
async function startRefusal(deps: RunDeps, acceptSettings: boolean): Promise<string | null> {
  const problem = await deps.startProblem();
  // With accepted settings the run's `install --yes` registers a missing service again.
  if (problem === null || (acceptSettings && problem.kind === "unregistered")) return null;
  return `${problem.why}. ${problem.fix}`;
}

/**
 * FB-112: a killed run whose core runs and could not be started again: nothing is stopped or
 * restored, and the run is closed so that no later start does either. `current` follows the
 * core that answers. Null: the run goes its usual way (also when the core is down).
 */
async function closeRunning(deps: RunDeps, run: Run): Promise<RunOutcome | null> {
  if (!run.isResumed()) return null;
  // One unanswered `/api/meta` is not "down": `coreGone` also asks the admin socket and the lock.
  if ((await deps.meta()) === null && (await deps.coreGone())) return null;
  const hint = await startRefusal(deps, run.opts.acceptSettings);
  if (hint === null) return null;
  await waitUntil(deps, deps.times.backMs, async () => (await deps.meta()) !== null);
  const answering = (await deps.meta())?.coreVersion ?? null;
  if (answering !== null && deps.currentVersion() !== answering) {
    try {
      deps.switchTo(answering);
    } catch (error) {
      deps.log(`switch failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (deps.walLeft()) {
    deps.log("a restore was left unfinished (-wal.replaced): the live database stays as it is");
  }
  const running = answering ?? deps.currentVersion() ?? run.opts.from;
  deps.log(`resume stopped nothing, ${running} keeps running: ${hint}`);
  return run.finish("failed", "service_unavailable", null, {
    hint,
    running,
    keepCopy: running === run.opts.to,
  });
}

/** The old version is to run again and the new one never took over: start it and watch it. */
async function keepOld(deps: RunDeps, run: Run, reason: string): Promise<RunOutcome> {
  run.step("return");
  try {
    // The core may be half-stopped or unloaded by the service tool: wait until it is gone or
    // answers, then start it (a running one is a no-op) so that the hub is never left unloaded.
    await waitUntil(
      deps,
      deps.times.stopMs,
      async () => (await deps.coreGone()) || (await deps.meta()) !== null,
    );
    await startOld(deps);
    // FB-112: accepted settings let the run begin with no service registered; `install` of the
    // old version registers one and starts it.
    if (
      run.opts.acceptSettings &&
      (await deps.meta()) === null &&
      (await deps.startProblem())?.kind === "unregistered"
    ) {
      await deps.install(run.opts.from);
    }
    if ((await watch(deps, run.opts.from)) !== null) return run.finish("failed", "return");
  } catch (error) {
    deps.log(`return failed: ${error instanceof Error ? error.message : String(error)}`);
    return run.finish("failed", "return");
  }
  return run.finish("failed", reason);
}

/** Never throws: the run is done, an old version that cannot be removed stays. */
async function pruneSoft(deps: RunDeps, keep: readonly string[]): Promise<void> {
  try {
    await deps.prune(keep);
  } catch (error) {
    deps.log(`prune failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Puts a store copy back and returns its devices. `known`: see `restoreStore` in `update-store.ts`. */
function restoreStore(run: Run, deps: RunDeps, copy: string, known: string[] | null): string[] {
  const { revocationsKept, devices } = deps.restoreStore(copy, known);
  if (revocationsKept) return devices;
  run.setDevicesUnchecked();
  deps.log(
    "the database before the restore could not be read: devices removed since the copy are paired again; check the device list",
  );
  return devices;
}

/**
 * The way back; its own failure is `failed` with the code `return`. It always reaches the start
 * of the old core and the watch, whatever the settings step says (a settings step that failed is
 * reported in the result with what to run by hand), and whether the core went away or not: only
 * the database restore waits for a core that is really gone.
 */
async function giveBack(deps: RunDeps, run: Run, reason: string): Promise<RunOutcome> {
  const { opts } = run;
  const closed = await closeRunning(deps, run);
  if (closed !== null) return closed;
  // A mark from before the way back is of the older copy that a rollback put in place; one that
  // the way back made itself (a killed run, resumed) stays.
  const again = run.returning();
  run.step("return");
  let settings: UpdateResult["settings"] = null;
  try {
    try {
      await deps.stopCore();
    } catch (error) {
      deps.log(`stop failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const gone = await waitUntil(deps, deps.times.stopMs, () => deps.coreGone());
    if (deps.currentVersion() !== opts.from) deps.switchTo(opts.from);
    const backup = run.backup();
    if (gone && backup !== null && (deps.storeSchema() !== backup.schema || deps.walLeft())) {
      if (!again) run.clearDevicesUnchecked();
      restoreStore(run, deps, backup.path, run.restored());
    }
    let started = false;
    if (opts.acceptSettings) {
      try {
        started = await deps.install(opts.from);
      } catch (error) {
        deps.log(`settings failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!started) settings = { failed: true, run: "agent-hub install" };
    }
    if (!started) await startOld(deps);
    if ((await watch(deps, opts.from)) !== null) return run.finish("failed", "return", settings);
  } catch (error) {
    deps.log(`return failed: ${error instanceof Error ? error.message : String(error)}`);
    return run.finish("failed", "return", settings);
  }
  return run.finish("rolled_back", reason, settings);
}

async function forward(deps: RunDeps, run: Run): Promise<RunOutcome> {
  const { opts } = run;
  run.step("start");
  if ((await deps.meta())?.coreVersion !== opts.to) {
    let started = false;
    try {
      started = await deps.startCore();
    } catch (error) {
      deps.log(`start failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!started) return giveBack(deps, run, "start");
  }
  run.step("watch");
  const problem = await watch(deps, opts.to);
  if (problem !== null) return giveBack(deps, run, problem);
  const outcome = run.finish("ok", null);
  await pruneSoft(deps, [opts.to, opts.from]);
  return outcome;
}

/** The reason for an error of the store module (`copy`, `copy_timeout`, `restore`), else `fallback`. */
const storeReason = (error: unknown, fallback: string): string =>
  error instanceof UpdateStoreError ? error.code : fallback;

/** Runs an update or a rollback to its end. Refuses with `update_busy` while another run lives. */
export async function runUpdate(deps: RunDeps, opts: RunOptions): Promise<RunOutcome> {
  if (!(await acquire(deps))) return { status: "busy", reason: "update_busy" };
  try {
    // A record is left by a killed run (or a live one): its database copy and its step are the
    // only way back, so a new run never overwrites it; `--resume` finishes it.
    const left = readUpdateFile(deps.stateDir).run;
    if (left !== null) {
      return (await isRunAlive(left, deps.identify))
        ? { status: "busy", reason: "update_busy" }
        : { status: "refused", reason: "interrupted" };
    }
    const run = new Run(deps, opts);
    await run.begin();
    // 1. Prepare: nothing is changed until the stop, so a problem here only ends the run. The new
    // version's settings step is tried as a dry run first, so that a failing one is found now.
    // FB-112: a core that could not be started again is never stopped.
    const hint = await startRefusal(deps, opts.acceptSettings);
    if (hint !== null) {
      deps.log(`the core could not be started again: ${hint}`);
      return run.finish("failed", "service_unavailable", null, { hint });
    }
    const problem = await deps.prepare(opts.to, opts.from);
    if (problem !== null) return run.finish("failed", problem);
    if (opts.acceptSettings && !(await deps.dryRun(opts.to)))
      return run.finish("failed", "settings");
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
    // 2. Stop: the core must really be gone before the store is copied. The stop tool's own
    // answer does not decide (systemd's may take 90 s, launchd's may fail on a gone job): the
    // core being gone does.
    run.step("stop");
    try {
      await deps.stopCore();
    } catch (error) {
      deps.log(`stop failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!(await waitUntil(deps, deps.times.stopMs, () => deps.coreGone()))) {
      return keepOld(deps, run, "stop");
    }
    // From here on everything that goes wrong is the way back, which always reaches the start.
    try {
      // 3. Backup.
      run.step("backup");
      const path = deps.backupPath(opts.from, opts.to);
      // A copy already recorded for this run is never made again (it would overwrite the way back).
      if (run.backup() === null) {
        try {
          run.setBackup({ path, schema: await deps.copyStore(path) });
        } catch (error) {
          return await giveBack(deps, run, storeReason(error, "backup"));
        }
      }
      // 4. Switch (a rollback also puts the older store back when its schema differs).
      run.step("switch");
      try {
        deps.switchTo(opts.to);
        if (opts.restoreBackup && deps.storeSchema() !== opts.restoreBackup.schema) {
          run.setRestored(restoreStore(run, deps, opts.restoreBackup.path, null));
        }
      } catch (error) {
        return await giveBack(deps, run, storeReason(error, "switch"));
      }
      // 5. Settings: `install --yes` of the new version also starts the service.
      if (opts.acceptSettings) {
        run.step("settings");
        if (!(await deps.install(opts.to))) return await giveBack(deps, run, "settings");
        run.step("start");
        run.step("watch");
        const wrong = await watch(deps, opts.to);
        if (wrong !== null) return await giveBack(deps, run, wrong);
        const outcome = run.finish("ok", null);
        await pruneSoft(deps, [opts.to, opts.from]);
        return outcome;
      }
      return await forward(deps, run);
    } catch (error) {
      deps.log(`run failed: ${error instanceof Error ? error.message : String(error)}`);
      return await giveBack(deps, run, "return");
    }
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
 * running); from any earlier step, or from the way back itself, it returns. Killed in `prepare`
 * (which may wait minutes for npm) with the old core still answering, nothing was touched yet:
 * the record is only closed, and the core is not stopped.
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
    if (
      record.step === "prepare" &&
      deps.currentVersion() === record.from &&
      (await deps.meta())?.coreVersion === record.from
    ) {
      try {
        deps.removeFile(`${deps.backupPath(record.from, record.to)}.check`);
      } catch {
        // a leftover copy is harmless
      }
      return run.finish("failed", "interrupted");
    }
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
