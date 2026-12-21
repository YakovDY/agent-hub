/**
 * FB-64 D4, CLI half: `agent-hub update`, `update-run` and `rollback` on two bundles made by the
 * bundle helper (9.9.1 running, 9.9.2 offered from a signed release folder), a real core
 * started by a fake service manager on a temp home. Short health times. The new version's core
 * is once fine, once broken (exits at once), once with a store that fails its check, once with a
 * schema that moved on.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { listVersions, readCurrent } from "@agent-hub/platform/layout";
import { startTimeOf } from "@agent-hub/platform/lifecycle";
import type { ServiceManager } from "@agent-hub/platform/service";
import { readUpdateFile } from "@agent-hub/platform/update-file";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import { BASE_API } from "../../core/test/support/core-process.ts";
import type { InstallContext } from "../src/install/context.ts";
import { fetchMeta } from "../src/install/preflight.ts";
import { run } from "../src/main.ts";
import {
  activate,
  assembleBundle,
  builtForBundle,
  bundleContext,
  removeBundles,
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
  let running: Promise<unknown>[] = [];
  let publicKey = "";
  let privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
  let installed: string[];
  let beforeStart: ((version: string) => void) | null;
  let checkStore: InstallContext["updateParts"] extends infer P ? never : never;
  void checkStore;
  let checkResult: { schema: number } | { code: string } | null;
  let apiPort: number;

  const coreMain = (version: string) =>
    join(installRoot, "versions", version, "node_modules", "@agent-hub", "core", "dist", "main.js");

  function fakeService(): ServiceManager {
    const manager = {
      kind: "launchd",
      label: "test",
      path: join(t.root, "svc"),
      restartHint: null,
      async start() {
        const version = readCurrent(installRoot)?.version ?? "";
        beforeStart?.(version);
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
        return { ok: true };
      },
      async stop() {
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
    options: { broken?: boolean; key?: typeof privateKey } = {},
  ) {
    const build = join(t.root, `build-${version}`);
    const bundle = assembleBundle(build, version);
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
    const live = child as ChildProcess | null;
    if (live !== null && live.exitCode === null) {
      live.kill("SIGKILL");
      await new Promise((done) => live.once("exit", done));
    }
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

  it("a checkout is told to use git", async () => {
    const result = await run(["update"], fakeIo().io, testContext(t, offset));
    expect(result).toBe(1);
  });

  it("updates: the run follows its record, the store is kept, the older version is rollbackable", async () => {
    makeRelease("9.9.2");
    assembleBundle(installRoot, "9.9.0");
    const result = await cli(["update", "--from", release, "--yes"]);
    expect(result.code, result.text).toBe(0);
    expect(result.text).toContain("Updated agent-hub from 9.9.1 to 9.9.2.");
    // Neither current nor previous: removed (no session host runs from it).
    expect(listVersions(installRoot)).toEqual(["9.9.1", "9.9.2"]);
    expect(readCurrent(installRoot)?.version).toBe("9.9.2");
    expect((await meta())?.coreVersion).toBe("9.9.2");
    expect(marker()).toEqual(["before"]);
    expect(installed).toEqual([]);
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

  it("a settings change is shown, asked once, and applied by the run", async () => {
    // 9.9.1 carries another fingerprint than the release: the settings changed.
    execFileSync("rm", ["-f", join(installRoot, "versions", "9.9.1", "bundle.json")]);
    writeFileSync(
      join(installRoot, "versions", "9.9.1", "bundle.json"),
      JSON.stringify({ schema: 1, version: "9.9.1", settings: "b".repeat(64) }),
    );
    makeRelease("9.9.2");
    const no = await run(
      ["update", "--from", release],
      fakeIo({ tty: true, answers: ["n"] }).io,
      ctx,
    );
    expect(no).toBe(1);
    expect(readCurrent(installRoot)?.version).toBe("9.9.1");
    const yes = fakeIo({ tty: true, answers: ["y"] });
    expect(await run(["update", "--from", release], yes.io, ctx)).toBe(0);
    expect(yes.text()).toContain("settings agent-hub writes outside its folder change in 9.9.2");
    expect(installed).toEqual(["9.9.2"]);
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
