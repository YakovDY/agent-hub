/**
 * FB-64 D4, CLI half: `agent-hub update`, `update-run` and `rollback` on two bundles made by the
 * bundle helper (9.9.1 running, 9.9.2 offered from a signed release folder), a real core
 * started by a fake service manager on a temp home. Short health times. The new version's core
 * is once fine, once broken (exits at once), once with a store that fails its check, once with a
 * schema that moved on.
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { listVersions, readCurrent } from "@agent-hub/platform/layout";
import { startTimeOf } from "@agent-hub/platform/lifecycle";
import type { ServiceManager, StartProblem } from "@agent-hub/platform/service";
import { fetchManifest, fetchVersion } from "@agent-hub/platform/update-fetch";
import { editUpdateFile, readUpdateFile } from "@agent-hub/platform/update-file";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import { BASE_API } from "../../core/test/support/core-process.ts";
import type { InstallContext } from "../src/install/context.ts";
import { fetchMeta } from "../src/install/preflight.ts";
import { withInstalledOffset } from "../src/install/update-deps.ts";
import { run } from "../src/main.ts";
import {
  activate,
  assembleBundle,
  builtForBundle,
  bundleContext,
  hasSdk,
  leaveOutSdk,
  removeBundles,
  SDK_FILE,
} from "./bundle-support.ts";
import {
  createTempHome,
  fakeIo,
  freeInstallOffset,
  type TempHome,
  testContext,
  writeConfig,
} from "./install-support.ts";

const gated = posixOnly("launchctl stub, plist and shell stubs");
const suite = builtForBundle()
  ? gated.describe
  : (name: string, ..._rest: unknown[]) => describe.skip(name, () => {});

const SETTINGS = "a".repeat(64);
const PLATFORM = `${process.platform}-${process.arch}`;

suite("agent-hub update, rollback and the run", { timeout: 180_000 }, () => {
  let t: TempHome;
  let offset: number;
  let installRoot: string;
  let release: string;
  let ctx: InstallContext;
  let child: ChildProcess | null = null;
  /** Every core a test started: `afterEach` leaves none behind. */
  let spawned: ChildProcess[] = [];
  let running: Promise<unknown>[] = [];
  let publicKey = "";
  let privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
  let installed: string[];
  let beforeStart: ((version: string) => void | Promise<void>) | null;
  let checkStore: InstallContext["updateParts"] extends infer P ? never : never;
  void checkStore;
  let checkResult: { schema: number } | { code: string } | null;
  /** FB-112: what the service manager says before a stop, and how often it was stopped. */
  let startProblem: StartProblem | null;
  let stops: number;
  let planText: string | null;
  let apiPort: number;

  const coreMain = (version: string) =>
    join(installRoot, "versions", version, "node_modules", "@agent-hub", "core", "dist", "main.js");

  function fakeService(): ServiceManager {
    const manager = {
      kind: "launchd",
      label: "test",
      path: join(t.root, "svc"),
      restartHint: null,
      async startProblem() {
        return startProblem;
      },
      async start() {
        const version = readCurrent(installRoot)?.version ?? "";
        await beforeStart?.(version);
        // Like a real service manager: a second start replaces the running core. Without this the
        // first one was lost and outlived the test.
        await manager.stop();
        child = spawn(
          join(installRoot, "current", "node", "bin", "node"),
          [join(installRoot, "current", "node_modules", "@agent-hub", "core", "dist", "main.js")],
          {
            env: {
              ...process.env,
              HOME: t.home,
              AGENT_HUB_HOME: t.stateDir,
              AGENT_HUB_PORT_OFFSET: String(offset),
              AGENT_HUB_DEV: "",
            },
            stdio: "ignore",
          },
        );
        spawned.push(child);
        return { ok: true };
      },
      async stop() {
        stops += 1;
        const live = child;
        child = null;
        if (live !== null && live.exitCode === null) {
          const gone = new Promise((done) => live.once("exit", done));
          live.kill("SIGTERM");
          await Promise.race([gone, new Promise((done) => setTimeout(done, 15_000))]);
          if (live.exitCode === null) live.kill("SIGKILL");
        }
        return { ok: true };
      },
    };
    return manager as unknown as ServiceManager;
  }

  /** A release folder for `version`: archive, signed manifest. `broken`: its core exits at once. */
  function makeRelease(
    version: string,
    options: { broken?: boolean; key?: typeof privateKey; noSdk?: string } = {},
  ) {
    const build = join(t.root, `build-${version}`);
    const bundle = assembleBundle(build, version);
    if (options.noSdk !== undefined) leaveOutSdk(bundle, options.noSdk);
    if (options.broken) writeFileSync(coreMainOf(bundle.dir), "process.exit(1);\n");
    mkdirSync(release, { recursive: true });
    const name = `agent-hub-${version}-${PLATFORM}.tar.gz`;
    execFileSync("tar", ["-czf", join(release, name), "-C", join(build, "versions"), version]);
    const bytes = readFileSync(join(release, name));
    const manifest = Buffer.from(
      JSON.stringify({
        schema: 1,
        version,
        commit: "abcdef1",
        createdAt: "2026-12-21T10:00:00.000Z",
        notes: `Notes of ${version}`,
        settings: SETTINGS,
        files: [
          {
            platform: PLATFORM,
            name,
            size: statSync(join(release, name)).size,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          },
        ],
      }),
    );
    writeFileSync(join(release, "manifest.json"), manifest);
    writeFileSync(
      join(release, "manifest.sig"),
      sign(null, manifest, options.key ?? privateKey).toString("base64"),
    );
    removeBundles(build);
  }
  const coreMainOf = (dir: string) =>
    join(dir, "node_modules", "@agent-hub", "core", "dist", "main.js");

  async function cli(args: string[], io = fakeIo({ tty: true })) {
    const code = await run(args, io.io, ctx);
    return { code, text: io.text() };
  }
  const meta = () => fetchMeta(apiPort, 1500);
  async function until<T>(what: string, probe: () => Promise<T | null | false>): Promise<T> {
    for (let i = 0; i < 200; i += 1) {
      const value = await probe();
      if (value) return value;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`timed out: ${what}`);
  }
  const marker = () => {
    const db = new DatabaseSync(join(t.stateDir, "hub.db"), { readOnly: true });
    try {
      return (db.prepare("SELECT v FROM test_marker").all() as { v: string }[]).map((r) => r.v);
    } finally {
      db.close();
    }
  };
  const schema = () => {
    const db = new DatabaseSync(join(t.stateDir, "hub.db"), { readOnly: true });
    try {
      return (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    } finally {
      db.close();
    }
  };

  beforeEach(async () => {
    t = createTempHome();
    offset = await freeInstallOffset();
    apiPort = BASE_API + offset;
    writeConfig(t);
    installRoot = join(t.root, "ir");
    release = join(t.root, "rel");
    installed = [];
    beforeStart = null;
    checkResult = null;
    startProblem = null;
    stops = 0;
    planText = "  settings.json: hook block changes\n";
    running = [];
    const pair = generateKeyPairSync("ed25519");
    privateKey = pair.privateKey;
    publicKey = pair.publicKey
      .export({ format: "der", type: "spki" })
      .subarray(-32)
      .toString("base64");
    const v1 = assembleBundle(installRoot, "9.9.1", { settings: SETTINGS });
    activate(v1);
    mkdirSync(t.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(t.stateDir, "install-manifest.json"),
      JSON.stringify({
        version: "9.9.1",
        installedAt: "2026-12-21T09:00:00.000Z",
        plistPath: null,
        label: "test",
        service: { kind: "launchd", path: join(t.root, "svc"), portOffset: offset },
        setups: [],
        settings: SETTINGS,
      }),
    );
    const env = { ...testContext(t, offset).env };
    ctx = {
      ...bundleContext(testContext(t, offset, { env }), v1),
      updateParts: {
        service: fakeService(),
        times: { stopMs: 10_000, metaMs: 6_000, holdMs: 1_500, pollMs: 100 },
        keys: [publicKey],
        hostVersions: async () => new Set(),
        plan: async (version) => ({
          ok: planText !== null,
          stdout: planText ?? "",
          stderr: `no plan for ${version}`,
        }),
        dryRun: async () => true,
        install: async (version) => {
          installed.push(version);
          // The real install (re)starts the service.
          await ctx.updateParts?.service?.start();
          return true;
        },
        checkStore: async () => checkResult ?? { schema: schemaNow() },
        start: async (options) => {
          running.push(
            run(
              [
                "update-run",
                "--from",
                options.from,
                "--to",
                options.to,
                ...(options.rollback ? ["--rollback"] : []),
                ...(options.acceptSettings ? ["--accept-settings"] : []),
              ],
              fakeIo().io,
              ctx,
            ),
          );
        },
      },
    };
    // The running hub: 9.9.1, with something in its store.
    await ctx.updateParts?.service?.start();
    await until("9.9.1 answers", meta);
    const db = new DatabaseSync(join(t.stateDir, "hub.db"));
    db.exec("CREATE TABLE test_marker (v TEXT); INSERT INTO test_marker VALUES ('before')");
    db.close();
  });
  const schemaNow = () => {
    try {
      return schema();
    } catch {
      return 0;
    }
  };

  afterEach(async () => {
    await Promise.allSettled(running);
    for (const live of spawned) {
      if (live.exitCode !== null || live.signalCode !== null) continue;
      const gone = new Promise((done) => live.once("exit", done));
      live.kill("SIGKILL");
      await gone;
    }
    spawned = [];
    child = null;
    removeBundles(installRoot);
    t.cleanup();
  });

  it("--check says what is there and downloads nothing; a source that fails is not 'up to date'", async () => {
    makeRelease("9.9.2");
    const found = await cli(["update", "--check", "--from", release]);
    expect(found.code, found.text).toBe(0);
    expect(found.text).toContain("Version 9.9.2 is available (running 9.9.1)");
    expect(found.text).toContain("Notes of 9.9.2");
    expect(listVersions(installRoot)).toEqual(["9.9.1"]);
    const missing = await cli(["update", "--check", "--from", join(t.root, "nowhere")]);
    expect(missing.code).toBe(1);
    expect(missing.text).toContain("cannot check for updates (not_found)");
    expect(missing.text).toContain('not "up to date"');
  });

  it("refuses a manifest signed with another key", async () => {
    makeRelease("9.9.2", { key: generateKeyPairSync("ed25519").privateKey });
    const result = await cli(["update", "--check", "--from", release]);
    expect(result.code).toBe(1);
    expect(result.text).toContain("(signature)");
  });

  it("the same or a lower version: up to date, or only with --to", async () => {
    makeRelease("9.9.1");
    expect((await cli(["update", "--from", release])).text).toContain("is up to date");
    execFileSync("rm", ["-rf", release]);
    makeRelease("9.9.0");
    const lower = await cli(["update", "--from", release]);
    expect(lower.text).toContain("use --to 9.9.0");
    expect(lower.code).toBe(0);
  });

  it("every child gets the port offset the install recorded, not the terminal's", () => {
    const terminal = { ...ctx, env: { ...ctx.env, AGENT_HUB_PORT_OFFSET: "7" } };
    expect(withInstalledOffset(terminal).env.AGENT_HUB_PORT_OFFSET).toBe(String(offset));
  });

  it("a checkout is told to use git", async () => {
    const result = await run(["update"], fakeIo().io, testContext(t, offset));
    expect(result).toBe(1);
  });

  it("updates: the run follows its record, the store is kept, the older version is rollbackable", async () => {
    makeRelease("9.9.2");
    assembleBundle(installRoot, "9.9.0");
    // FB-118: the run installs nothing, and the service's copy of node still follows it.
    const runtime = join(installRoot, "runtime", "agent-hub");
    mkdirSync(join(installRoot, "runtime"));
    writeFileSync(runtime, "the node of an older version");
    const result = await cli(["update", "--from", release, "--yes"]);
    expect(result.code, result.text).toBe(0);
    expect(result.text).toContain("Updated agent-hub from 9.9.1 to 9.9.2.");
    // Neither current nor previous: removed (no session host runs from it).
    expect(listVersions(installRoot)).toEqual(["9.9.1", "9.9.2"]);
    expect(readCurrent(installRoot)?.version).toBe("9.9.2");
    expect((await meta())?.coreVersion).toBe("9.9.2");
    expect(marker()).toEqual(["before"]);
    expect(installed).toEqual([]);
    expect(readFileSync(runtime).equals(readFileSync(process.execPath))).toBe(true);
    const file = readUpdateFile(t.stateDir);
    expect(file.run).toBeNull();
    expect(file.last).toMatchObject({ result: "ok", from: "9.9.1", to: "9.9.2" });
    expect(file.backups).toHaveLength(1);
    expect(existsSync(file.backups[0]?.path ?? "")).toBe(true);

    // And back.
    const back = await cli(["rollback", "--yes"]);
    expect(back.code, back.text).toBe(0);
    expect(back.text).toContain("Went back agent-hub from 9.9.2 to 9.9.1.");
    expect(readCurrent(installRoot)?.version).toBe("9.9.1");
    expect((await meta())?.coreVersion).toBe("9.9.1");
    expect(marker()).toEqual(["before"]);
  });

  /** The installed settings differ from the release's. */
  const settingsChanged = () => {
    const path = join(t.stateDir, "install-manifest.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...manifest, settings: "b".repeat(64) }));
  };

  it("a settings change is shown after its plan and asked separately from the update", async () => {
    settingsChanged();
    makeRelease("9.9.2");
    const noUpdate = fakeIo({ tty: true, answers: ["n"] });
    expect(await run(["update", "--from", release], noUpdate.io, ctx)).toBe(1);
    expect(noUpdate.text()).toContain("approvals and questions that are open");
    expect(listVersions(installRoot)).toEqual(["9.9.1"]);
    const noSettings = fakeIo({ tty: true, answers: ["y", "n"] });
    expect(await run(["update", "--from", release], noSettings.io, ctx)).toBe(1);
    expect(noSettings.text()).toContain("hook block changes");
    expect(noSettings.text()).toContain("settings not accepted. Nothing changed.");
    expect(readCurrent(installRoot)?.version).toBe("9.9.1");
    const yes = fakeIo({ tty: true, answers: ["y", "y"] });
    expect(await run(["update", "--from", release], yes.io, ctx)).toBe(0);
    expect(yes.text()).toContain(
      "settings entries that agent-hub writes outside its folder change in 9.9.2",
    );
    expect(installed).toEqual(["9.9.2"]);
  });

  it("--yes answers only the update; a settings change is asked in a terminal, else needs --accept-settings", async () => {
    settingsChanged();
    makeRelease("9.9.2");
    const stopped = await cli(["update", "--from", release, "--yes"], fakeIo({ tty: false }));
    expect(stopped.code).toBe(1);
    expect(stopped.text).toContain("--accept-settings");
    expect(readCurrent(installRoot)?.version).toBe("9.9.1");
    expect(readUpdateFile(t.stateDir).last).toBeNull();
    // A terminal asks the settings question although `--yes` answered the first one; "n" stops.
    const declined = await cli(
      ["update", "--from", release, "--yes"],
      fakeIo({ tty: true, answers: ["n"] }),
    );
    expect(declined.code).toBe(1);
    expect(declined.text).toContain("settings not accepted. Nothing changed.");
    expect(readCurrent(installRoot)?.version).toBe("9.9.1");
    const done = await cli(["update", "--from", release, "--yes", "--accept-settings"]);
    expect(done.code, done.text).toBe(0);
    expect(installed).toEqual(["9.9.2"]);
  });

  it("a terminal asks the settings question even with --yes, and its yes goes through", async () => {
    settingsChanged();
    makeRelease("9.9.2");
    const asked = await cli(
      ["update", "--from", release, "--yes"],
      fakeIo({ tty: true, answers: ["y"] }),
    );
    expect(asked.code, asked.text).toBe(0);
    expect(asked.text).toContain("settings entries that agent-hub writes outside its folder");
    expect(installed).toEqual(["9.9.2"]);
  });

  it("without plan text a settings change cannot be accepted", async () => {
    settingsChanged();
    planText = null;
    makeRelease("9.9.2");
    const result = await cli(["update", "--from", release, "--yes", "--accept-settings"]);
    expect(result.code).toBe(1);
    expect(result.text).toContain("plan cannot be shown");
    expect(readCurrent(installRoot)?.version).toBe("9.9.1");
    expect(installed).toEqual([]);
  });

  it("a missing installed fingerprint counts as changed; rollback asks the same way", async () => {
    makeRelease("9.9.2");
    const ok = await cli(["update", "--from", release, "--yes"]);
    expect(ok.code, ok.text).toBe(0);
    // 9.9.1 carries another fingerprint than what is installed now: its return changes settings.
    writeFileSync(
      join(installRoot, "versions", "9.9.1", "bundle.json"),
      JSON.stringify({ schema: 1, version: "9.9.1", settings: "d".repeat(64) }),
    );
    const refused = await cli(["rollback", "--yes"], fakeIo({ tty: false }));
    expect(refused.code).toBe(1);
    expect(refused.text).toContain("--accept-settings");
    expect(readCurrent(installRoot)?.version).toBe("9.9.2");
    const back = await cli(["rollback", "--yes", "--accept-settings"]);
    expect(back.code, back.text).toBe(0);
    expect(installed).toEqual(["9.9.1"]);
  });

  it("a new core that exits at once: back by itself, the store untouched", async () => {
    makeRelease("9.9.2", { broken: true });
    const result = await cli(["update", "--from", release, "--yes"]);
    expect(result.code).toBe(1);
    expect(result.text).toContain(
      "Version 9.9.2 did not work (health); agent-hub 9.9.1 runs again.",
    );
    expect(readCurrent(installRoot)?.version).toBe("9.9.1");
    expect((await meta())?.coreVersion).toBe("9.9.1");
    expect(marker()).toEqual(["before"]);
    expect(readUpdateFile(t.stateDir).last).toMatchObject({
      result: "rolled_back",
      reason: "health",
    });
  });

  const NO_WINDOWS: StartProblem = {
    kind: "windows",
    why: "Windows programs cannot be called from this distro",
    fix: "wsl --shutdown",
  };

  it("FB-112: an update and a rollback that could not start the core again stop nothing", async () => {
    makeRelease("9.9.2");
    const ok = await cli(["update", "--from", release, "--yes"]);
    expect(ok.code, ok.text).toBe(0);
    makeRelease("9.9.3");
    const epoch = (await meta())?.epoch;
    startProblem = NO_WINDOWS;
    stops = 0;
    for (const [args, to] of [
      [["update", "--from", release, "--yes"], "9.9.3"],
      [["rollback", "--yes"], "9.9.1"],
    ] as const) {
      const result = await cli([...args]);
      expect(result.code, result.text).toBe(1);
      expect(result.text).toContain("(service_unavailable)");
      expect(result.text).toContain("wsl --shutdown");
      expect(readUpdateFile(t.stateDir).last).toMatchObject({
        result: "failed",
        reason: "service_unavailable",
        to,
      });
    }
    expect(stops).toBe(0);
    expect(readCurrent(installRoot)?.version).toBe("9.9.2");
    expect((await meta())?.epoch).toBe(epoch);
  });

  it("FB-112: accepted settings register a missing service again; a disabled one still holds", async () => {
    settingsChanged();
    makeRelease("9.9.2");
    const args = ["update", "--from", release, "--yes", "--accept-settings"];
    startProblem = { kind: "disabled", why: "the task is disabled", fix: "Enable it." };
    stops = 0;
    const refused = await cli(args);
    expect(refused.text).toContain("(service_unavailable)");
    // The service manager's own way out is printed.
    expect(refused.text).toContain("the task is disabled. Enable it.");
    expect(stops).toBe(0);
    startProblem = { kind: "unregistered", why: "no task", fix: "Run agent-hub install." };
    const done = await cli(args);
    expect(done.code, done.text).toBe(0);
    expect(installed).toEqual(["9.9.2"]);
  });

  it("a store that fails its check: nothing is stopped or switched", async () => {
    makeRelease("9.9.2");
    checkResult = { code: "migration" };
    const result = await cli(["update", "--from", release, "--yes"]);
    expect(result.code).toBe(1);
    expect(result.text).toContain("(migration)");
    expect(readCurrent(installRoot)?.version).toBe("9.9.1");
    expect((await meta())?.coreVersion).toBe("9.9.1");
    expect(readUpdateFile(t.stateDir).last).toMatchObject({
      result: "failed",
      reason: "migration",
    });
  });

  it("a schema that moved on goes back with the old database", async () => {
    makeRelease("9.9.2", { broken: true });
    const before = schema();
    beforeStart = (version) => {
      if (version !== "9.9.2") return;
      const db = new DatabaseSync(join(t.stateDir, "hub.db"));
      db.exec(`PRAGMA user_version = ${before + 1}; INSERT INTO test_marker VALUES ('by 9.9.2')`);
      db.close();
    };
    const result = await cli(["update", "--from", release, "--yes"]);
    expect(result.text).toContain("agent-hub 9.9.1 runs again");
    expect(schema()).toBe(before);
    expect(marker()).toEqual(["before"]);
  });

  /**
   * A run that was killed: the process is gone mid-step. In this process the step never
   * returns (the run is abandoned at `step`), its record stays, and its lock is left behind
   * with a dead pid. A throw would not do: after the stop every error is the way back.
   */
  async function killedRun(version: string, args: string[], step: string): Promise<void> {
    const fetched = await fetchManifest(release, { keys: [publicKey] });
    await fetchVersion(release, fetched.manifest, installRoot, { keys: [publicKey] });
    void run(["update-run", "--from", "9.9.1", "--to", version, ...args], fakeIo().io, ctx);
    await until(
      "the run reached the step",
      async () => readUpdateFile(t.stateDir).run?.step === step,
    );
    const dead = spawnSync(process.execPath, ["-e", ""]).pid ?? 0;
    writeFileSync(
      join(t.stateDir, "update.lock"),
      JSON.stringify({ pid: dead, startTime: "gone" }),
    );
    // The record names the dead process, not this test's.
    editUpdateFile(t.stateDir, (file) => {
      if (file.run !== null) Object.assign(file.run, { pid: dead, pidStartedAt: "gone" });
      return file;
    });
    expect(readUpdateFile(t.stateDir).run).not.toBeNull();
  }

  it("a run killed after `switch` is not restarted; `update` finishes it and the old core is up", async () => {
    settingsChanged();
    makeRelease("9.9.2");
    // The settings step of the new version is where the process dies: after `switch`, the core stopped.
    const real = ctx.updateParts?.install;
    ctx.updateParts = {
      ...ctx.updateParts,
      install: async (version) => {
        if (version === "9.9.2") return new Promise<boolean>(() => {});
        return real?.(version) ?? false;
      },
    };
    await killedRun("9.9.2", ["--accept-settings"], "settings");
    expect(readUpdateFile(t.stateDir).run?.step).toBe("settings");
    expect(readCurrent(installRoot)?.version).toBe("9.9.2");
    expect(await meta()).toBeNull();
    // A new run never overwrites the record or the copy it holds.
    const copy = readUpdateFile(t.stateDir).run?.backup?.path ?? "";
    expect(existsSync(copy)).toBe(true);
    const refused = await cli(["update-run", "--from", "9.9.1", "--to", "9.9.2"]);
    expect(refused.code).toBe(1);
    expect(refused.text).toContain("interrupted");
    expect(existsSync(copy)).toBe(true);
    // `--resume` (here through `update`) takes it back.
    const resumed = await cli(["update", "--from", release]);
    expect(resumed.text).toContain("agent-hub 9.9.1 runs again");
    expect(readCurrent(installRoot)?.version).toBe("9.9.1");
    expect((await meta())?.coreVersion).toBe("9.9.1");
    expect(marker()).toEqual(["before"]);
    expect(installed).toEqual(["9.9.1"]);
    expect(readUpdateFile(t.stateDir)).toMatchObject({
      run: null,
      last: { result: "rolled_back", reason: "interrupted" },
    });
  });

  it("a run killed after `start` with a changed schema: the old database is back and the core is up", async () => {
    makeRelease("9.9.2", { broken: true });
    const before = schema();
    beforeStart = (version) => {
      if (version !== "9.9.2") return;
      const db = new DatabaseSync(join(t.stateDir, "hub.db"));
      db.exec(`PRAGMA user_version = ${before + 1}; INSERT INTO test_marker VALUES ('by 9.9.2')`);
      db.close();
      return new Promise<void>(() => {});
    };
    await killedRun("9.9.2", [], "start");
    expect(readUpdateFile(t.stateDir).run?.step).toBe("start");
    await until("the new version touched the schema", async () => schemaNow() === before + 1);
    beforeStart = null;
    const resumed = await cli(["update", "--from", release]);
    expect(resumed.text).toMatch(/Version 9\.9\.2 did not work|agent-hub 9\.9\.2/);
    expect((await meta())?.coreVersion).toBe("9.9.1");
    expect(schema()).toBe(before);
    expect(marker()).toEqual(["before"]);
    expect(readCurrent(installRoot)?.version).toBe("9.9.1");
    expect(readUpdateFile(t.stateDir).run).toBeNull();
  });

  describe("FB-105: a release without the Agent SDK", () => {
    const sdkDir = () => join(t.root, "sdk");
    const versionDir = (version: string) => join(installRoot, "versions", version);
    const npm = () => join(installRoot, "npm");
    beforeEach(() => {
      mkdirSync(sdkDir());
      // No test reaches the real registry.
      ctx.env.AGENT_HUB_NPM_REGISTRY = "http://127.0.0.1:1";
    });
    const release99 = () => makeRelease("9.9.2", { noSdk: sdkDir() });
    /** What a finished download of 0.3.x leaves: the version unpacked, without the package. */
    async function unpackedBy03x(): Promise<void> {
      release99();
      const fetched = await fetchManifest(release, { keys: [publicKey] });
      await expect(
        fetchVersion(release, fetched.manifest, installRoot, {
          keys: [publicKey],
          npmRegistry: "http://127.0.0.1:1",
        }),
      ).rejects.toMatchObject({ code: "npm_network" });
    }

    it("update takes the file from the --from folder; rollback needs none", async () => {
      release99();
      copyFileSync(join(sdkDir(), SDK_FILE), join(release, SDK_FILE));
      const result = await cli(["update", "--from", release, "--yes"]);
      expect(result.code, result.text).toBe(0);
      expect(result.text).toContain("Getting @anthropic-ai/claude-agent-sdk 0.3.333 from");
      expect(hasSdk(versionDir("9.9.2"))).toBe(true);
      expect(existsSync(join(npm(), SDK_FILE))).toBe(true);
      const back = await cli(["rollback", "--yes"]);
      expect(back.code, back.text).toBe(0);
      expect(back.text).not.toContain("Getting ");
      expect((await meta())?.coreVersion).toBe("9.9.1");
    });

    it("without npm, update changes nothing and says where to put the file", async () => {
      release99();
      const epoch = (await meta())?.epoch;
      const result = await cli(["update", "--from", release, "--yes"]);
      expect(result.code).toBe(1);
      expect(result.text).toContain("the download failed (npm_network)");
      expect(result.text).toContain(join(npm(), SDK_FILE));
      expect(result.text).toContain("agent-hub 9.9.1 keeps running.");
      expect((await meta())?.epoch).toBe(epoch);
      expect(readCurrent(installRoot)?.version).toBe("9.9.1");
      expect(readUpdateFile(t.stateDir).last).toBeNull();
    });

    it("a run 0.3.x starts never stops the core without the package, and records an old code", async () => {
      await unpackedBy03x();
      const epoch = (await meta())?.epoch;
      const result = await cli(["update-run", "--from", "9.9.1", "--to", "9.9.2"]);
      expect(result.code).toBe(1);
      expect(readUpdateFile(t.stateDir).last).toMatchObject({
        result: "failed",
        reason: "network",
      });
      expect((await meta())?.epoch).toBe(epoch);
      expect(readCurrent(installRoot)?.version).toBe("9.9.1");
      expect(readFileSync(join(t.stateDir, "logs", "update-run.log"), "utf8")).toContain(
        join(npm(), SDK_FILE),
      );
      // The hand-placed file is the way out, and the same run then goes through.
      mkdirSync(npm(), { recursive: true });
      writeFileSync(join(npm(), SDK_FILE), "not it");
      await cli(["update-run", "--from", "9.9.1", "--to", "9.9.2"]);
      expect(readUpdateFile(t.stateDir).last).toMatchObject({ reason: "hash" });
      copyFileSync(join(sdkDir(), SDK_FILE), join(npm(), SDK_FILE));
      const done = await cli(["update-run", "--from", "9.9.1", "--to", "9.9.2"]);
      expect(done.code, done.text).toBe(0);
      expect(hasSdk(versionDir("9.9.2"))).toBe(true);
      expect((await meta())?.coreVersion).toBe("9.9.2");
    });
  });

  it("a second run is refused while one holds the lock", async () => {
    mkdirSync(t.stateDir, { recursive: true });
    writeFileSync(
      join(t.stateDir, "update.lock"),
      JSON.stringify({ pid: process.pid, startTime: await startTimeOf(process.pid) }),
    );
    const result = await cli(["update-run", "--from", "9.9.1", "--to", "9.9.2"]);
    expect(result.code).toBe(1);
    expect(result.text).toContain("update_busy");
  });
});
