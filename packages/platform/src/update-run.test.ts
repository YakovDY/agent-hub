import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { editUpdateFile, readUpdateFile } from "./update-file.ts";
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
const TIMES = { stopMs: 5_000, metaMs: 5_000, holdMs: 4_000, pollMs: 500 };

/** A pretend machine: a core that is `running` with a version and an epoch, a store with a schema. */
function machine(options: { newSchema?: number; behaviour?: Record<string, unknown> } = {}) {
  const calls: string[] = [];
  const state = {
    current: "1.0.0",
    running: { version: "1.0.0", epoch: "e1" } as { version: string; epoch: string } | null,
    schema: 6,
    time: 0,
    epochs: 1,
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
    now: () => new Date(Date.UTC(2026, 11, 21) + state.time),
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
    },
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
    meta: async () =>
      state.running === null
        ? null
        : { coreVersion: state.running.version, epoch: state.running.epoch },
    providersOn: async () => b.providers || state.running?.version === "1.0.0",
    prune: async (keep) => {
      calls.push(`prune ${keep.join(",")}`);
    },
    log: () => {},
  };
  return { deps, calls, state };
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

  it("from `backup` returns to the old version", async () => {
    const { deps, state } = machine();
    state.running = null;
    record("backup");
    expect(await resumeRun(deps)).toMatchObject({ status: "rolled_back", reason: "interrupted" });
    expect(state.running?.version).toBe("1.0.0");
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
  expect(DEFAULT_RUN_TIMES).toMatchObject({ metaMs: 30_000, holdMs: 60_000 });
  mkdirSync(dir, { recursive: true });
});
