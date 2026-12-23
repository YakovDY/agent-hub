import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editUpdateFile, isRunAlive, readUpdateFile } from "./update-file.ts";
import {
  DEFAULT_RUN_TIMES,
  type RunDeps,
  type RunOptions,
  resumeDecision,
  resumeRun,
  runUpdate,
} from "./update-run.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ahu-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const OPTS: RunOptions = { kind: "update", from: "1.0.0", to: "1.1.0", acceptSettings: false };
const TIMES = {
  stopMs: 5_000,
  metaMs: 5_000,
  holdMs: 4_000,
  pollMs: 500,
  gapMs: 3_000,
  backMs: 3_000,
};

/** A pretend machine: a core that is `running` with a version and an epoch, a store with a schema. */
function machine(options: { newSchema?: number; behaviour?: Record<string, unknown> } = {}) {
  const calls: string[] = [];
  const state = {
    current: "1.0.0",
    running: { version: "1.0.0", epoch: "e1" } as { version: string; epoch: string } | null,
    schema: 6,
    time: 0,
    /** Wall-clock ms added without the monotonic clock moving (a sleeping Mac, a clock change). */
    skew: 0,
    epochs: 1,
    /** Answers `meta` should miss, by call number from now: a function of the poll's time. */
    silent: null as null | ((time: number) => boolean),
    dry: true,
    walLeft: false,
    /** What `meta` answers is also decided by this hook, once per call. */
    onMeta: null as null | ((time: number) => void),
    holder: null as null | "same" | "gone",
  };
  const b = {
    prepare: null as string | null,
    check: { schema: 7 } as { schema: number } | { code: string },
    stopOk: true,
    gone: true,
    newCoreStarts: true,
    newCoreLoops: false,
    providers: true,
    oldCoreStarts: true,
    installNew: true,
    installOld: true,
    /** FB-112: what the service manager says, as a kind. */
    blocked: null as string | null,
    ...options.behaviour,
  };
  const boot = (version: string) => {
    if (version === "1.1.0" && !b.newCoreStarts) return;
    state.epochs += 1;
    state.running = { version, epoch: `e${state.epochs}` };
    if (version === "1.1.0") state.schema = options.newSchema ?? 7;
  };
  const deps: RunDeps = {
    stateDir: dir,
    times: TIMES,
    pid: process.pid,
    now: () => new Date(Date.UTC(2026, 11, 21) + state.time + state.skew),
    mono: () => state.time,
    sleep: async (ms) => {
      state.time += ms;
      // A crash loop: the core restarts (a new epoch) as time passes.
      if (b.newCoreLoops && state.running?.version === "1.1.0") boot("1.1.0");
    },
    startTimeOf: async () => "t0",
    identify: async () => state.holder ?? "gone",
    backupPath: (from, to) => join(dir, "backup", `hub-update-${from}-to-${to}.db`),
    currentVersion: () => state.current,
    prepare: async () => b.prepare,
    startProblem: async () => {
      if (b.blocked === null) return null;
      calls.push("asked");
      return { kind: b.blocked, why: "why", fix: "fix" };
    },
    dryRun: async () => state.dry,
    checkStore: async () => b.check,
    stopCore: async () => {
      calls.push("stop");
      if (b.stopOk && b.gone) state.running = null;
      return b.stopOk;
    },
    coreGone: async () => state.running === null,
    startCore: async () => {
      calls.push(`start ${state.current}`);
      if (state.current === "1.1.0" ? b.newCoreStarts : b.oldCoreStarts) boot(state.current);
      return true;
    },
    copyStore: async (dest) => {
      calls.push(`copy ${dest.endsWith(".check") ? "check" : "backup"}`);
      return state.schema;
    },
    storeSchema: () => state.schema,
    restoreStore: (copy) => {
      calls.push("restore");
      state.schema = 6;
      void copy;
      return { revocationsKept: true, devices: [] };
    },
    walLeft: () => state.walLeft,
    removeFile: () => {},
    switchTo: (v) => {
      calls.push(`switch ${v}`);
      state.current = v;
    },
    install: async (v) => {
      calls.push(`install ${v}`);
      if (v === "1.1.0" ? !b.installNew : !b.installOld) return false;
      boot(v);
      return true;
    },
    meta: async () => {
      state.onMeta?.(state.time);
      if (state.silent?.(state.time)) return null;
      return state.running === null
        ? null
        : { coreVersion: state.running.version, epoch: state.running.epoch };
    },
    providersOn: async () => b.providers || state.running?.version === "1.0.0",
    prune: async (keep) => {
      calls.push(`prune ${keep.join(",")}`);
    },
    log: () => {},
  };
  return { deps, calls, state, behaviour: b };
}

describe("runUpdate", () => {
  it("goes forward: copy and check, stop, backup, switch, start, watch, prune", async () => {
    const { deps, calls } = machine();
    const outcome = await runUpdate(deps, OPTS);
    expect(outcome).toMatchObject({ status: "ok", reason: null });
    expect(calls).toEqual([
      "copy check",
      "stop",
      "copy backup",
      "switch 1.1.0",
      "start 1.1.0",
      "prune 1.1.0,1.0.0",
    ]);
    const file = readUpdateFile(dir);
    expect(file.run).toBeNull();
    expect(file.last).toMatchObject({ result: "ok", from: "1.0.0", to: "1.1.0", reason: null });
    expect(file.backups).toHaveLength(1);
    expect(file.backups[0]).toMatchObject({ version: "1.0.0", schema: 6 });
    expect(existsSync(join(dir, "update.lock"))).toBe(false);
  });

  it("applies the settings first when accepted, and keeps only two copies", async () => {
    const { deps, calls } = machine();
    for (const version of ["0.8.0", "0.9.0"]) {
      editUpdateFile(dir, (file) => ({
        ...file,
        backups: [...file.backups, { version, path: join(dir, version), schema: 5, at: "x" }],
      }));
    }
    const outcome = await runUpdate(deps, { ...OPTS, acceptSettings: true });
    expect(outcome.status).toBe("ok");
    expect(calls).toContain("install 1.1.0");
    expect(calls).not.toContain("start 1.1.0");
    expect(readUpdateFile(dir).backups.map((b) => b.version)).toEqual(["1.0.0", "0.8.0"]);
  });

  it("ends before any change when the new folder is bad or the store check fails", async () => {
    const bad = machine({ behaviour: { prepare: "space" } });
    expect(await runUpdate(bad.deps, OPTS)).toMatchObject({ status: "failed", reason: "space" });
    expect(bad.calls).toEqual([]);
    const store = machine({ behaviour: { check: { code: "migration" } } });
    expect(await runUpdate(store.deps, OPTS)).toMatchObject({
      status: "failed",
      reason: "migration",
    });
    expect(store.calls).toEqual(["copy check"]);
    expect(store.state.current).toBe("1.0.0");
  });

  it("a core that does not stop leaves the old one running: failed `stop`, nothing switched", async () => {
    const { deps, state, calls } = machine({ behaviour: { gone: false } });
    const outcome = await runUpdate(deps, OPTS);
    expect(outcome).toMatchObject({ status: "failed", reason: "stop" });
    expect(state.current).toBe("1.0.0");
    expect(calls).not.toContain("copy backup");
  });

  it("returns by itself when the new version never answers", async () => {
    const { deps, state, calls } = machine({ behaviour: { newCoreStarts: false } });
    const outcome = await runUpdate(deps, OPTS);
    expect(outcome).toMatchObject({ status: "rolled_back", reason: "health" });
    expect(state.current).toBe("1.0.0");
    expect(state.running?.version).toBe("1.0.0");
    expect(calls).toContain("start 1.0.0");
    expect(calls).not.toContain("restore");
    expect(readUpdateFile(dir).last).toMatchObject({ result: "rolled_back", reason: "health" });
  });

  it("returns when the core crashes in a loop (the epoch keeps changing)", async () => {
    const { deps, state } = machine({ behaviour: { newCoreLoops: true } });
    expect(await runUpdate(deps, OPTS)).toMatchObject({
      status: "rolled_back",
      reason: "unstable",
    });
    expect(state.running?.version).toBe("1.0.0");
  });

  it("returns when a required provider is off", async () => {
    const { deps } = machine({ behaviour: { providers: false } });
    expect(await runUpdate(deps, OPTS)).toMatchObject({
      status: "rolled_back",
      reason: "providers",
    });
  });

  it("puts the store copy back only when the schema differs", async () => {
    const same = machine({ newSchema: 6, behaviour: { newCoreStarts: false } });
    await runUpdate(same.deps, OPTS);
    expect(same.calls).not.toContain("restore");
    const differs = machine({ newSchema: 7, behaviour: { newCoreLoops: true } });
    expect(await runUpdate(differs.deps, OPTS)).toMatchObject({ status: "rolled_back" });
    expect(differs.calls).toContain("restore");
    expect(differs.state.schema).toBe(6);
  });

  it("the settings of the old version come back with the way back", async () => {
    const { deps, calls } = machine({ behaviour: { newCoreStarts: false } });
    const outcome = await runUpdate(deps, { ...OPTS, acceptSettings: true });
    expect(outcome.status).toBe("rolled_back");
    expect(calls.filter((c) => c.startsWith("install"))).toEqual([
      "install 1.1.0",
      "install 1.0.0",
    ]);
  });

  it("is `failed` with the code `return` when the old version does not come back", async () => {
    const { deps } = machine({ behaviour: { newCoreStarts: false, oldCoreStarts: false } });
    expect(await runUpdate(deps, OPTS)).toMatchObject({ status: "failed", reason: "return" });
    expect(readUpdateFile(dir).last).toMatchObject({ result: "failed", reason: "return" });
  });

  it("refuses a second run while the lock is held, and replaces a stale lock", async () => {
    const live = machine();
    live.state.holder = "same";
    writeFileSync(join(dir, "update.lock"), JSON.stringify({ pid: 1, startTime: "x" }));
    expect(await runUpdate(live.deps, OPTS)).toEqual({ status: "busy", reason: "update_busy" });
    expect(existsSync(join(dir, "update.lock"))).toBe(true);
    live.state.holder = "gone";
    expect((await runUpdate(live.deps, OPTS)).status).toBe("ok");
  });

  it("a restore that cannot keep removed devices out says so in the run's log", async () => {
    const { deps } = machine();
    deps.currentVersion = () => "1.1.0";
    const lines: string[] = [];
    deps.restoreStore = () => ({ revocationsKept: false, devices: [] });
    deps.log = (line) => lines.push(line);
    await runUpdate(deps, {
      kind: "rollback",
      from: "1.1.0",
      to: "1.0.0",
      acceptSettings: false,
      restoreBackup: { path: join(dir, "old.db"), schema: 3 },
    });
    expect(lines.join("\n")).toContain("check the device list");
    // FB-107: and the record says it, for the settings page.
    expect(readUpdateFile(dir).last).toMatchObject({ devicesUnchecked: true });
  });

  it("the way back of a rollback knows which devices the older store had", async () => {
    const { deps } = machine();
    deps.currentVersion = () => "1.1.0";
    // The older version never answers, so the newer one comes back.
    deps.meta = async () => null;
    const known: unknown[] = [];
    let schema = 9;
    deps.storeSchema = () => schema;
    deps.copyStore = async () => 9;
    deps.restoreStore = (_copy, devices) => {
      known.push(devices);
      schema = schema === 9 ? 3 : 9;
      return { revocationsKept: true, devices: ["kept"] };
    };
    await runUpdate(deps, {
      kind: "rollback",
      from: "1.1.0",
      to: "1.0.0",
      acceptSettings: false,
      restoreBackup: { path: join(dir, "old.db"), schema: 3 },
    });
    expect(known).toEqual([null, ["kept"]]);
  });

  it("FB-107: a rollback that comes back to the newer store leaves nothing to check", async () => {
    const { deps } = machine();
    deps.currentVersion = () => "1.1.0";
    deps.meta = async () => null;
    let schema = 9;
    deps.storeSchema = () => schema;
    deps.copyStore = async () => 9;
    const kept = [false, true];
    deps.restoreStore = () => {
      schema = schema === 9 ? 3 : 9;
      return { revocationsKept: kept.shift() ?? true, devices: [] };
    };
    await runUpdate(deps, {
      kind: "rollback",
      from: "1.1.0",
      to: "1.0.0",
      acceptSettings: false,
      restoreBackup: { path: join(dir, "old.db"), schema: 3 },
    });
    expect(kept).toEqual([]);
    expect(readUpdateFile(dir).last).not.toHaveProperty("devicesUnchecked");
  });

  it("a rollback restores the older store when its schema differs", async () => {
    const { deps, calls } = machine();
    deps.currentVersion = () => "1.1.0";
    const outcome = await runUpdate(deps, {
      kind: "rollback",
      from: "1.1.0",
      to: "1.0.0",
      acceptSettings: false,
      restoreBackup: { path: join(dir, "old.db"), schema: 3 },
    });
    expect(calls).toContain("restore");
    expect(calls).not.toContain("copy check");
    expect(["ok", "rolled_back"]).toContain(outcome.status);
  });
});

describe("a run that must not lose the way back", () => {
  const killed = (step: string) =>
    editUpdateFile(dir, (file) => ({
      ...file,
      run: {
        kind: "update",
        from: "1.0.0",
        to: "1.1.0",
        step: step as never,
        pid: 1,
        pidStartedAt: "t-old",
        startedAt: "x",
        acceptSettings: false,
        backup: { path: join(dir, "b.db"), schema: 6 },
      },
    }));

  it("refuses a new run while a killed run's record is there; the copy stays", async () => {
    const { deps, calls } = machine();
    killed("switch");
    expect(await runUpdate(deps, OPTS)).toEqual({ status: "refused", reason: "interrupted" });
    expect(calls).toEqual([]);
    expect(readUpdateFile(dir).run).toMatchObject({
      step: "switch",
      backup: { path: join(dir, "b.db"), schema: 6 },
    });
    expect(existsSync(join(dir, "update.lock"))).toBe(false);
    // The same record, its process alive: busy, not interrupted.
    deps.identify = async () => "same";
    expect(await runUpdate(deps, OPTS)).toEqual({ status: "busy", reason: "update_busy" });
  });

  it("goes on to start and watch the old version when the settings step fails on the way back", async () => {
    const { deps, calls, state } = machine({
      behaviour: { newCoreStarts: false, installOld: false },
    });
    const outcome = await runUpdate(deps, { ...OPTS, acceptSettings: true });
    expect(outcome).toMatchObject({ status: "rolled_back" });
    expect(calls).toContain("start 1.0.0");
    expect(state.running?.version).toBe("1.0.0");
    expect(readUpdateFile(dir).last?.settings).toEqual({ failed: true, run: "agent-hub install" });
    // A settings step that throws is the same.
    const thrown = machine({ behaviour: { newCoreStarts: false } });
    thrown.deps.install = async (v) => {
      if (v === "1.0.0") throw new Error("settings.json is not valid JSON");
      return false;
    };
    const again = await runUpdate(thrown.deps, { ...OPTS, acceptSettings: true });
    expect(again).toMatchObject({ status: "rolled_back", result: { settings: { failed: true } } });
    expect(thrown.state.running?.version).toBe("1.0.0");
  });

  it("tries the new version's settings as a dry run before the stop", async () => {
    const { deps, calls, state } = machine();
    state.dry = false;
    expect(await runUpdate(deps, { ...OPTS, acceptSettings: true })).toMatchObject({
      status: "failed",
      reason: "settings",
    });
    expect(calls).toEqual([]);
    expect(state.running?.version).toBe("1.0.0");
  });

  it("starts the old core again and watches it when the core will not go", async () => {
    const { deps, calls, state } = machine({ behaviour: { gone: false } });
    const outcome = await runUpdate(deps, OPTS);
    expect(outcome).toMatchObject({ status: "failed", reason: "stop" });
    expect(calls).toContain("start 1.0.0");
    expect(state.running?.version).toBe("1.0.0");
    // ... and when it does not come back either, it says so.
    const lost = machine({ behaviour: { gone: false } });
    lost.deps.meta = async () => null;
    expect(await runUpdate(lost.deps, OPTS)).toMatchObject({ status: "failed", reason: "return" });
  });

  it("two starts cannot both take a stale lock", async () => {
    const a = machine();
    const b = machine();
    a.deps.pid = 111;
    b.deps.pid = 222;
    for (const m of [a, b]) {
      m.deps.identify = async ({ pid }) => (pid === 1 ? "gone" : "same");
      m.deps.startTimeOf = async (pid) => `t${pid}`;
    }
    writeFileSync(join(dir, "update.lock"), JSON.stringify({ pid: 1, startTime: "x" }));
    const [first, second] = await Promise.all([runUpdate(a.deps, OPTS), runUpdate(b.deps, OPTS)]);
    expect([first.status, second.status].sort()).toEqual(["busy", "ok"]);
    expect(existsSync(join(dir, "update.lock.takeover"))).toBe(false);
  });
});

describe("every path after the stop ends with a running core", () => {
  const breakRecord = () => {
    // The record cannot be written any more: a directory sits where the file was.
    rmSync(join(dir, "update.json"), { recursive: true, force: true });
    mkdirSync(join(dir, "update.json"));
  };

  it("goes on when update.json cannot be written after the stop", async () => {
    const ok = machine();
    const stop = ok.deps.stopCore;
    ok.deps.stopCore = async () => {
      breakRecord();
      return stop();
    };
    expect(await runUpdate(ok.deps, OPTS)).toMatchObject({ status: "ok" });
    expect(ok.state.running?.version).toBe("1.1.0");
    rmSync(join(dir, "update.json"), { recursive: true });
    const back = machine({ newSchema: 7, behaviour: { newCoreLoops: true } });
    const stopBack = back.deps.stopCore;
    back.deps.stopCore = async () => {
      breakRecord();
      return stopBack();
    };
    expect(await runUpdate(back.deps, OPTS)).toMatchObject({ status: "rolled_back" });
    expect(back.state.running?.version).toBe("1.0.0");
    // The copy kept in memory is still the way back for the database.
    expect(back.calls, JSON.stringify(back.calls)).toContain("restore");
  });

  it("a throwing step after the stop is the way back, not an exception", async () => {
    const m = machine();
    m.deps.copyStore = async (dest) => {
      if (dest.endsWith(".check")) return 6;
      throw new Error("disk");
    };
    expect(await runUpdate(m.deps, OPTS)).toMatchObject({
      status: "rolled_back",
      reason: "backup",
    });
    const sw = machine();
    sw.deps.switchTo = (v) => {
      if (v === "1.1.0") throw new Error("link");
      sw.state.current = v;
    };
    expect(await runUpdate(sw.deps, OPTS)).toMatchObject({ status: "rolled_back" });
    expect(sw.state.running?.version).toBe("1.0.0");
  });

  it("the stop tool's answer does not decide, the core being gone does", async () => {
    const m = machine();
    m.deps.stopCore = async () => {
      m.state.running = null;
      return false;
    };
    expect(await runUpdate(m.deps, OPTS)).toMatchObject({ status: "ok" });
    const throwing = machine();
    throwing.deps.stopCore = async () => {
      throwing.state.running = null;
      throw new Error("tool");
    };
    expect(await runUpdate(throwing.deps, OPTS)).toMatchObject({ status: "ok" });
  });

  it("keeps trying to start the old core for 30 s when the core will not go", async () => {
    const m = machine();
    let tries = 0;
    m.deps.coreGone = async () => false;
    m.deps.stopCore = async () => {
      m.state.running = null;
      return false;
    };
    m.deps.startCore = async () => {
      tries += 1;
      if (tries >= 3) m.state.running = { version: "1.0.0", epoch: "e9" };
      return false;
    };
    expect(await runUpdate(m.deps, OPTS)).toMatchObject({ status: "failed", reason: "stop" });
    expect(tries).toBe(3);
    expect(m.state.running?.version).toBe("1.0.0");
  });

  it("the return starts the old core even when the new one never went away, and skips only the restore", async () => {
    const m = machine({ newSchema: 7, behaviour: { newCoreStarts: false } });
    let asked = 0;
    m.deps.coreGone = async () => {
      asked += 1;
      return asked === 1 || m.state.running === null;
    };
    // The core stays up after the stop of the way back: nothing answers "gone" there.
    m.deps.startCore = async () => {
      m.calls.push(`start ${m.state.current}`);
      m.state.epochs += 1;
      m.state.running = { version: m.state.current, epoch: `e${m.state.epochs}` };
      return false;
    };
    const outcome = await runUpdate(m.deps, OPTS);
    expect(outcome.status).toBe("rolled_back");
    expect(m.state.current).toBe("1.0.0");
    expect(m.state.running?.version).toBe("1.0.0");
  });

  it("restores the store when a restore died half way (the WAL was left aside)", async () => {
    const m = machine({ newSchema: 6, behaviour: { newCoreStarts: false } });
    m.state.walLeft = true;
    await runUpdate(m.deps, OPTS);
    expect(m.calls).toContain("restore");
  });

  it("a result is written before old versions are pruned, and a failing prune is only logged", async () => {
    const m = machine();
    m.deps.prune = async () => {
      expect(readUpdateFile(dir).last).toMatchObject({ result: "ok" });
      throw new Error("busy");
    };
    expect(await runUpdate(m.deps, OPTS)).toMatchObject({ status: "ok" });
    expect(readUpdateFile(dir).run).toBeNull();
  });

  it("a lock or a record without a start time is dead once it is over an hour old", async () => {
    const m = machine();
    m.deps.identify = async () => "unknown";
    const old = new Date(Date.now() - 2 * 3_600_000).toISOString();
    writeFileSync(join(dir, "update.lock"), JSON.stringify({ pid: 1, startTime: null, at: old }));
    expect(await runUpdate(m.deps, OPTS)).toMatchObject({ status: "ok" });
    writeFileSync(
      join(dir, "update.lock"),
      JSON.stringify({ pid: 1, startTime: null, at: new Date().toISOString() }),
    );
    const again = machine();
    again.deps.identify = async () => "unknown";
    expect(await runUpdate(again.deps, OPTS)).toEqual({ status: "busy", reason: "update_busy" });
    const fresh = { pid: 1, pidStartedAt: null, startedAt: new Date().toISOString() };
    expect(await isRunAlive(fresh, async () => "unknown")).toBe(true);
    expect(await isRunAlive({ ...fresh, startedAt: old }, async () => "unknown")).toBe(false);
    expect(await isRunAlive({ ...fresh, pidStartedAt: "t" }, async () => "same")).toBe(true);
  });
});

describe("the watch", () => {
  it("restarts its count after a sleep (wall clock far ahead of the poll)", async () => {
    const { deps, state } = machine();
    let skipped: number | null = null;
    state.onMeta = (time) => {
      if (skipped === null && time >= 2_000) {
        skipped = time;
        state.skew += 10 * 60_000;
      }
    };
    expect(await runUpdate(deps, OPTS)).toMatchObject({ status: "ok" });
    expect(skipped).not.toBeNull();
    expect(state.time).toBeGreaterThanOrEqual((skipped ?? 0) + TIMES.holdMs - TIMES.pollMs);
  });

  it("is not fooled by the wall clock going back", async () => {
    const { deps, state } = machine();
    let jumped = false;
    state.onMeta = (time) => {
      if (!jumped && time >= 2_000) {
        jumped = true;
        state.skew -= 3_600_000;
      }
    };
    expect(await runUpdate(deps, OPTS)).toMatchObject({ status: "ok" });
  });

  it("allows a few missed answers in a row, not a core that is gone", async () => {
    const few = machine();
    few.state.silent = (time) => time >= 1_500 && time < 3_000;
    expect(await runUpdate(few.deps, OPTS)).toMatchObject({ status: "ok" });
    const gone = machine();
    gone.state.silent = (time) => time >= 1_500 && gone.state.running?.version === "1.1.0";
    expect(await runUpdate(gone.deps, OPTS)).toMatchObject({
      status: "rolled_back",
      reason: "unstable",
    });
  });

  it("allows one restart (epoch change), not two", async () => {
    const once = machine();
    let booted = 0;
    once.state.onMeta = (time) => {
      if (booted < 1 && time >= 1_500) {
        booted += 1;
        once.state.epochs += 1;
        once.state.running = { version: "1.1.0", epoch: `e${once.state.epochs}` };
      }
    };
    expect(await runUpdate(once.deps, OPTS)).toMatchObject({ status: "ok" });
    const twice = machine();
    let count = 0;
    twice.state.onMeta = (time) => {
      if (count < 2 && time >= 1_500 + count * 1_000 && twice.state.running?.version === "1.1.0") {
        count += 1;
        twice.state.epochs += 1;
        twice.state.running = { version: "1.1.0", epoch: `e${twice.state.epochs}` };
      }
    };
    expect(await runUpdate(twice.deps, OPTS)).toMatchObject({
      status: "rolled_back",
      reason: "unstable",
    });
  });

  it("gives the first answer 150 s", async () => {
    const { deps, state } = machine({ behaviour: { newCoreStarts: false } });
    deps.times = { ...TIMES, metaMs: DEFAULT_RUN_TIMES.metaMs };
    state.onMeta = (time) => {
      if (time >= 100_000 && state.current === "1.1.0" && state.running === null) {
        state.running = { version: "1.1.0", epoch: "slow" };
      }
    };
    expect(await runUpdate(deps, OPTS)).toMatchObject({ status: "ok" });
    expect(state.time).toBeGreaterThanOrEqual(100_000);
  });
});

describe("resumeRun", () => {
  const record = (step: string) =>
    editUpdateFile(dir, (file) => ({
      ...file,
      run: {
        kind: "update",
        from: "1.0.0",
        to: "1.1.0",
        step: step as never,
        pid: 1,
        pidStartedAt: null,
        startedAt: "x",
        acceptSettings: false,
        backup: { path: join(dir, "b.db"), schema: 6 },
      },
    }));

  it("decides from the step", () => {
    const file = record("start");
    expect(resumeDecision(file.run)).toBe("forward");
    expect(resumeDecision(record("watch").run)).toBe("forward");
    for (const step of ["prepare", "stop", "backup", "switch", "settings", "return"]) {
      expect(resumeDecision(record(step).run)).toBe("return");
    }
    expect(resumeDecision(null)).toBe("none");
  });

  it("from `watch` only watches the new version (the core runs already)", async () => {
    const { deps, state, calls } = machine();
    state.current = "1.1.0";
    state.running = { version: "1.1.0", epoch: "e9" };
    record("watch");
    expect(await resumeRun(deps)).toMatchObject({ status: "ok" });
    expect(calls).not.toContain("stop");
    expect(readUpdateFile(dir).run).toBeNull();
  });

  it("from `prepare` closes the record and leaves the running core alone", async () => {
    const { deps, state, calls } = machine();
    record("prepare");
    expect(await resumeRun(deps)).toMatchObject({ status: "failed", reason: "interrupted" });
    expect(calls).toEqual([]);
    expect(state.running?.epoch).toBe("e1");
    expect(readUpdateFile(dir).run).toBeNull();
  });

  it("from `prepare` starts the old core when it does not answer", async () => {
    const { deps, state } = machine();
    state.running = null;
    record("prepare");
    expect(await resumeRun(deps)).toMatchObject({ reason: "interrupted" });
    expect(state.running).toMatchObject({ version: "1.0.0" });
  });

  it("from `backup` returns to the old version", async () => {
    const { deps, state } = machine();
    state.running = null;
    record("backup");
    expect(await resumeRun(deps)).toMatchObject({ status: "rolled_back", reason: "interrupted" });
    expect(state.running?.version).toBe("1.0.0");
  });

  const closed = { status: "failed", reason: "service_unavailable" };

  it("FB-112: closes the run without stopping; `current` follows the answering core", async () => {
    const { deps, state, calls } = machine({ behaviour: { blocked: "windows" } });
    state.current = "1.1.0";
    record("switch");
    expect(await resumeRun(deps)).toMatchObject(closed);
    expect(calls).toEqual(["asked", "switch 1.0.0"]);
    expect(state.running?.epoch).toBe("e1");
    expect(readUpdateFile(dir)).toMatchObject({
      run: null,
      last: { result: "failed", running: "1.0.0", hint: "why. fix" },
      backups: [],
    });
    expect(await resumeRun(deps)).toEqual({ status: "none", reason: null });
  });

  it("FB-112: when the new version runs, its copy stays for a rollback and nothing is restored", async () => {
    const lines: string[] = [];
    const bad = machine({ behaviour: { blocked: "windows", providers: false } });
    bad.state.current = "1.1.0";
    bad.state.running = { version: "1.1.0", epoch: "e9" };
    bad.state.walLeft = true;
    bad.deps.log = (line) => lines.push(line);
    record("watch");
    expect(await resumeRun(bad.deps)).toMatchObject(closed);
    for (const done of ["stop", "restore", "switch 1.0.0"]) expect(bad.calls).not.toContain(done);
    expect(lines.join()).toContain("-wal.replaced");
    expect(readUpdateFile(dir)).toMatchObject({
      run: null,
      last: { running: "1.1.0" },
      backups: [{ version: "1.0.0", schema: 6 }],
    });
  });

  it("FB-112: a healthy new version still ends ok", async () => {
    const { deps, state } = machine({ behaviour: { blocked: "windows" } });
    state.current = "1.1.0";
    state.running = { version: "1.1.0", epoch: "e9" };
    record("watch");
    expect(await resumeRun(deps)).toMatchObject({ status: "ok" });
  });

  it("FB-112: one unanswered /api/meta is not a core that is down", async () => {
    const { deps, calls } = machine({ behaviour: { blocked: "windows" } });
    // The admin socket or the lock still show it.
    deps.meta = async () => null;
    record("backup");
    expect(await resumeRun(deps)).toMatchObject(closed);
    expect(calls).not.toContain("stop");
  });

  it("FB-112: a core that is already down is returned as before", async () => {
    const { deps, state } = machine({ behaviour: { blocked: "windows" } });
    state.running = null;
    record("backup");
    expect(await resumeRun(deps)).toMatchObject({ status: "rolled_back" });
  });

  it("does nothing without a record, and not while another run lives", async () => {
    const { deps, state } = machine();
    expect(await resumeRun(deps)).toEqual({ status: "none", reason: null });
    record("watch");
    state.holder = "same";
    writeFileSync(join(dir, "update.lock"), JSON.stringify({ pid: 1, startTime: "x" }));
    expect(await resumeRun(deps)).toEqual({ status: "busy", reason: "update_busy" });
  });
});

it("the default times are the ones of the plan", () => {
  expect(DEFAULT_RUN_TIMES).toMatchObject({ metaMs: 150_000, holdMs: 60_000, stopMs: 120_000 });
  mkdirSync(dir, { recursive: true });
});

describe("startProblem in a run (FB-112)", () => {
  const options = { kind: "update", from: "1.0.0", to: "1.1.0" } as const;

  it("refuses before the stop and records the way out", async () => {
    const { deps, calls } = machine({ behaviour: { blocked: "disabled" } });
    const outcome = await runUpdate(deps, { ...options, acceptSettings: true });
    expect(outcome).toMatchObject({ status: "failed", result: { hint: "why. fix" } });
    expect(calls).toEqual(["asked"]);
  });

  it("an unregistered service with accepted settings goes on, and keepOld registers it", async () => {
    const { deps, calls, state } = machine({
      behaviour: { blocked: "unregistered", gone: false, stopOk: false },
    });
    // The stop unloads the core's service and a plain start brings nothing back.
    deps.stopCore = async () => {
      calls.push("stop");
      state.silent = () => !calls.includes("install 1.0.0");
      return false;
    };
    deps.startCore = async () => false;
    expect(await runUpdate(deps, { ...options, acceptSettings: true })).toMatchObject({
      status: "failed",
      reason: "stop",
    });
    expect(calls).toContain("install 1.0.0");
  });
});
