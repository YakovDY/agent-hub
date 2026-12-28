/**
 * FB-98 D1: `agent-hub install` and `uninstall` from a bundle folder (laid out by
 * `bundle-support.ts`) on a temp HOME with the recording stubs: only `current` paths are
 * recorded, a checkout install is taken over and handed back, and the core starts from `current`.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { listVersions, readCurrent } from "@agent-hub/platform/layout";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import {
  BASE_API,
  type CoreProcess,
  startCore,
  stopCore,
  waitForMeta,
} from "../../core/test/support/core-process.ts";
import type { InstallContext } from "../src/install/context.ts";
import { run } from "../src/main.ts";
import {
  type AssembledBundle,
  activate,
  assembleBundle,
  builtForBundle,
  bundleContext,
  removeBundles,
} from "./bundle-support.ts";
import {
  createTempHome,
  FOREIGN_SETTINGS,
  fakeIo,
  freeInstallOffset,
  readClaudeCalls,
  type TempHome,
  testContext,
  tree,
  writeConfig,
} from "./install-support.ts";

const gated = posixOnly("launchctl stub, plist and shell stubs");
// Needs `npm run build` first (like the built-product test): without a build the file is skipped.
const suite = builtForBundle()
  ? gated.describe
  : (name: string, ..._rest: unknown[]) => describe.skip(name, () => {});

suite("agent-hub from a bundle", { timeout: 180_000 }, () => {
  let t: TempHome;
  let offset: number;
  let core: CoreProcess | null = null;
  let checkoutCtx: InstallContext;
  let bundleCtx: InstallContext;
  let bundle: AssembledBundle;
  let other: AssembledBundle;
  let installRoot: string;
  let current: string;

  beforeEach(async () => {
    t = createTempHome();
    offset = await freeInstallOffset();
    writeConfig(t);
    installRoot = join(t.root, "ir");
    current = join(installRoot, "current");
    bundle = assembleBundle(installRoot, "9.9.9", { settings: "c".repeat(64) });
    other = assembleBundle(installRoot, "9.9.8");
    // A checkout whose share server and core are stand-ins: they only have to exist.
    const fakeShare = join(t.root, "checkout", "packages", "mcp-share", "dist", "main.js");
    mkdirSync(join(fakeShare, ".."), { recursive: true });
    writeFileSync(fakeShare, "// fake built share server\n");
    const env = { ...testContext(t, offset).env, AGENT_HUB_INSTALL_ROOT: installRoot };
    checkoutCtx = testContext(t, offset, {
      env,
      setupInputs: { claude: { mcpShareMain: fakeShare } },
    });
    bundleCtx = bundleContext(testContext(t, offset, { env }), bundle);
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    removeBundles(installRoot);
    t.cleanup();
  });

  async function startHubCore(): Promise<void> {
    core = startCore(t.stateDir, offset);
    await waitForMeta(BASE_API + offset, core);
  }
  async function stopHubCore(): Promise<void> {
    if (core) expect(await stopCore(core)).toBe(0);
    core = null;
  }
  async function cli(ctx: InstallContext, args: string[]) {
    const io = fakeIo();
    const code = await run(args, io.io, ctx);
    return { code, text: io.text() };
  }
  const plist = () => readFileSync(t.plist, "utf8");
  const settings = () => readFileSync(t.settings, "utf8");

  it("refuses to install while `current` is not this version, and changes nothing", async () => {
    const before = tree(t.home);
    for (const args of [
      ["install", "--dry-run"],
      ["install", "--yes"],
    ]) {
      const missing = await cli(bundleCtx, args);
      expect(missing.code).toBe(1);
      expect(missing.text).toContain("does not point into versions/");
      expect(missing.text).toContain("Nothing changed.");
    }
    activate(other);
    const wrong = await cli(bundleCtx, ["install", "--yes"]);
    expect(wrong.code).toBe(1);
    expect(wrong.text).toContain("points to version 9.9.8");
    expect(readCurrent(installRoot)?.version).toBe("9.9.8");
    expect(listVersions(installRoot)).toEqual(["9.9.8", "9.9.9"]);
    expect(tree(t.home)).toEqual(before);
    expect(existsSync(t.plist)).toBe(false);
  });

  it("a dry run works from a version that is not current, with the same paths", async () => {
    activate(other);
    const plan = await cli(bundleCtx, ["install", "--dry-run"]);
    expect(plan.code, plan.text).toBe(0);
    expect(plan.text).toContain(
      join(current, "node_modules", "@agent-hub", "core", "dist", "main.js"),
    );
    expect((await cli(bundleCtx, ["install", "--yes"])).code).toBe(1);
  });

  it("plans and installs with `current` paths only, then uninstalls everything", async () => {
    activate(bundle);
    const plan = await cli(bundleCtx, ["install", "--dry-run"]);
    expect(plan.code, plan.text).toBe(0);
    expect(plan.text).toContain(
      join(current, "node_modules", "@agent-hub", "core", "dist", "main.js"),
    );
    expect(plan.text).not.toContain("versions");
    expect(existsSync(t.plist)).toBe(false);

    await startHubCore();
    const done = await cli(bundleCtx, ["install", "--yes"]);
    expect(done.code, done.text).toBe(0);
    expect(done.text).not.toContain("versions");
    const doctor = await cli(bundleCtx, ["doctor"]);
    expect(doctor.code, doctor.text).toBe(0);
    for (const id of ["install.block", "install.mcp", "install.node", "sdk.version"]) {
      expect(doctor.text).toContain(`PASS  ${id}`);
    }
    await stopHubCore();

    const stable = join(current, "node_modules", "@agent-hub");
    // FB-118: the service runs its own copy of node; hooks and the link keep `current`'s.
    const runtime = join(installRoot, "runtime", "agent-hub");
    expect(plist()).toContain(`<string>${runtime}</string>`);
    expect(plist()).not.toContain(join(current, "node", "bin", "node"));
    expect(lstatSync(runtime).isFile()).toBe(true);
    expect(plist()).toContain(join(stable, "core", "dist", "main.js"));
    expect(plist()).not.toContain("versions");
    expect(readlinkSync(t.link)).toBe(join(stable, "cli", "bin", "agent-hub-bundle"));
    expect(readFileSync(t.mcpState, "utf8")).toContain(
      join(stable, "mcp-share", "dist", "main.js"),
    );
    expect(settings()).not.toContain("versions");
    const manifest = JSON.parse(readFileSync(join(t.stateDir, "install-manifest.json"), "utf8"));
    expect(manifest.version).toBe("9.9.9");
    expect(manifest.settings).toBe("c".repeat(64));
    expect(JSON.stringify(manifest)).not.toContain("versions");

    // Something of the user's in versions/ is not ours: it and its folder stay.
    mkdirSync(join(installRoot, "versions", "mine"));
    writeFileSync(join(installRoot, "versions", "mine", "keep.txt"), "x");
    mkdirSync(join(installRoot, "npm"));
    writeFileSync(join(installRoot, "npm", "claude-agent-sdk-0.3.333.tgz"), "x");
    const unplan = await cli(bundleCtx, ["uninstall"]);
    expect(unplan.text).toContain(`Bundle version: ${bundle.dir} (remove)`);
    expect(unplan.text).not.toContain(join(installRoot, "versions", "mine"));
    expect(unplan.text).toContain(
      `Service's copy of node: ${join(installRoot, "runtime")} (remove)`,
    );
    const gone = await cli(bundleCtx, ["uninstall", "--yes"]);
    expect(gone.code, gone.text).toBe(0);
    expect(existsSync(t.plist)).toBe(false);
    expect(existsSync(t.link)).toBe(false);
    expect(existsSync(t.mcpState)).toBe(false);
    expect(existsSync(t.stateDir)).toBe(false);
    expect(existsSync(bundle.dir)).toBe(false);
    expect(existsSync(other.dir)).toBe(false);
    expect(existsSync(join(installRoot, "versions", "mine", "keep.txt"))).toBe(true);
    expect(existsSync(join(installRoot, "npm"))).toBe(false);
    expect(existsSync(join(installRoot, "runtime"))).toBe(false);
    expect(() => lstatSync(current)).toThrow();
  });

  it("copies the node once, keeps an equal copy and replaces a different one", async () => {
    activate(bundle);
    const runtime = join(installRoot, "runtime", "agent-hub");
    const plan = await cli(bundleCtx, ["install", "--dry-run"]);
    expect(plan.code, plan.text).toBe(0);
    expect(plan.text).toContain(`runs ${runtime} `);
    expect(existsSync(join(installRoot, "runtime"))).toBe(false);

    const install = async () => {
      const done = await cli(bundleCtx, ["install", "--yes", "--no-wait"]);
      expect(done.code, done.text).toBe(0);
    };
    await install();
    const first = lstatSync(runtime);
    expect(first.isFile()).toBe(true);
    expect(first.mode & 0o777).toBe(0o755);
    expect(readFileSync(runtime).equals(readFileSync(process.execPath))).toBe(true);
    await install();
    expect(lstatSync(runtime).ino).toBe(first.ino);

    writeFileSync(runtime, "another node");
    await install();
    expect(readFileSync(runtime).equals(readFileSync(process.execPath))).toBe(true);
    expect(readdirSync(join(installRoot, "runtime"))).toEqual(["agent-hub"]);
  });

  it("fails at a named step when the node cannot be copied, and loads no service", async () => {
    activate(bundle);
    writeFileSync(join(installRoot, "runtime"), "a file where the folder goes");
    const failed = await cli(bundleCtx, ["install", "--yes", "--no-wait"]);
    expect(failed.code).toBe(1);
    expect(failed.text).toContain("failed at runtime node");
    expect(existsSync(t.plist)).toBe(false);
  });

  it("takes a checkout install over in place, keeps the data, and hands it back", async () => {
    mkdirSync(join(t.home, ".claude"), { recursive: true });
    writeFileSync(t.settings, FOREIGN_SETTINGS);
    await startHubCore();
    expect((await cli(checkoutCtx, ["install", "--yes"])).code).toBe(0);
    const checkoutPlist = plist();
    expect(readFileSync(t.mcpState, "utf8")).toContain("checkout");
    writeFileSync(join(t.stateDir, "keep.txt"), "state stays\n");

    // Checkout -> bundle.
    activate(bundle);
    const over = await cli(bundleCtx, ["install", "--yes"]);
    expect(over.code, over.text).toBe(0);
    expect(plist()).not.toBe(checkoutPlist);
    expect(plist()).toContain(
      join(current, "node_modules", "@agent-hub", "core", "dist", "main.js"),
    );
    expect(readlinkSync(t.link)).toContain(join(current, "node_modules"));
    expect(readFileSync(t.mcpState, "utf8")).toContain(join(current, "node_modules"));
    expect(readFileSync(t.mcpState, "utf8")).not.toContain("checkout");
    expect(readClaudeCalls(t).some((line) => line.startsWith("mcp remove"))).toBe(true);
    expect(readFileSync(join(t.stateDir, "keep.txt"), "utf8")).toBe("state stays\n");
    expect(existsSync(join(t.stateDir, "hub.db"))).toBe(true);

    // Bundle -> checkout, the way back.
    const back = await cli(checkoutCtx, ["install", "--yes"]);
    expect(back.code, back.text).toBe(0);
    expect(plist()).toBe(checkoutPlist);
    expect(readlinkSync(t.link)).not.toContain("node_modules");
    expect(readFileSync(t.mcpState, "utf8")).toContain("checkout");
    expect(readFileSync(join(t.stateDir, "keep.txt"), "utf8")).toBe("state stays\n");

    // And the bundle again, then an uninstall from the checkout undoes it cleanly.
    expect((await cli(bundleCtx, ["install", "--yes"])).code).toBe(0);
    await stopHubCore();
    const gone = await cli(checkoutCtx, ["uninstall", "--yes"]);
    expect(gone.code, gone.text).toBe(0);
    // The bundle install is not touched; the path that stays is named.
    expect(gone.text).toContain(`Left the bundle install in ${installRoot}`);
    expect(existsSync(bundle.dir)).toBe(true);
    expect(readCurrent(installRoot)?.version).toBe("9.9.9");
    expect(existsSync(t.link)).toBe(false);
    expect(existsSync(t.mcpState)).toBe(false);
    expect(existsSync(t.plist)).toBe(false);
    expect(readFileSync(t.settings, "utf8")).toBe(FOREIGN_SETTINGS);
  });

  it("the link runs the bundled node when PATH has none, through links, spaces and Cyrillic", () => {
    const place = join(t.root, "ір з пробілом");
    const moved = assembleBundle(place, "9.9.9");
    activate(moved);
    const bin = join(t.root, "мій bin");
    mkdirSync(bin);
    const link = join(bin, "agent-hub");
    symlinkSync(
      join(place, "current", "node_modules", "@agent-hub", "cli", "bin", "agent-hub-bundle"),
      link,
    );
    const second = join(t.root, "second");
    symlinkSync(link, second);
    for (const command of [link, second]) {
      const result = spawnSync(command, ["--help"], {
        env: { PATH: "/usr/bin:/bin", HOME: t.home },
        encoding: "utf8",
      });
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("Usage: agent-hub");
      expect(result.status).toBe(0);
    }
    removeBundles(place);
  });

  it("starts the core from `current`: its version is the bundle's, and it serves the web client", async () => {
    activate(bundle);
    mkdirSync(t.stateDir, { recursive: true, mode: 0o700 });
    const main = join(current, "node_modules", "@agent-hub", "core", "dist", "main.js");
    const child = spawn(join(current, "node", "bin", "node"), [main], {
      env: {
        ...process.env,
        HOME: t.home,
        AGENT_HUB_HOME: t.stateDir,
        AGENT_HUB_PORT_OFFSET: String(offset),
        AGENT_HUB_DEV: "",
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const exit = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
    core = { child, home: t.stateDir, exit, stderr: () => stderr };
    const meta = await waitForMeta(BASE_API + offset, core);
    expect(meta.coreVersion).toBe("9.9.9");
    const page = await fetch(`http://127.0.0.1:${BASE_API + offset}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<html");
    await stopHubCore();
  });
});
