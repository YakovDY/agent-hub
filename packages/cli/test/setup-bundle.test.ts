/**
 * FB-98 D3, the CLI half: `agent-hub setup` from a bundle (laid out by `bundle-support.ts`) on a
 * temp HOME with the recording stubs: the checks, the ports, `current` and the install, the way
 * back after a "no" or a failure, and the browser (a recorder; never a real one).
 */
import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { join } from "node:path";
import { readCurrent } from "@agent-hub/platform/layout";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import {
  BASE_API,
  type CoreProcess,
  startCore,
  stopCore,
  waitForMeta,
} from "../../core/test/support/core-process.ts";
import { parseNetstat } from "../src/commands/setup.ts";
import type { InstallContext } from "../src/install/context.ts";
import { run } from "../src/main.ts";
import {
  type AssembledBundle,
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
  readCalls,
  type TempHome,
  testContext,
  tree,
  writeConfig,
} from "./install-support.ts";

const gated = posixOnly("launchctl stub, plist and shell stubs");
const suite = builtForBundle()
  ? gated.describe
  : (name: string, ..._rest: unknown[]) => describe.skip(name, () => {});

suite("agent-hub setup", { timeout: 180_000 }, () => {
  let t: TempHome;
  let offset: number;
  let core: CoreProcess | null = null;
  let busy: Server | null = null;
  let bundle: AssembledBundle;
  let other: AssembledBundle;
  let installRoot: string;
  let opened: string[];
  let signedOut: boolean | null;
  let ctx: InstallContext;
  let browser: boolean;
  let netstat: string | null;

  beforeEach(async () => {
    t = createTempHome();
    offset = await freeInstallOffset([10]);
    writeConfig(t);
    installRoot = join(t.root, "ir");
    bundle = assembleBundle(installRoot, "9.9.9");
    other = assembleBundle(installRoot, "9.9.8");
    opened = [];
    signedOut = false;
    browser = true;
    netstat = null;
    ctx = {
      ...bundleContext(testContext(t, offset), bundle),
      setupInputs: { claude: { signedOutCheck: async () => signedOut } },
      setupHost: {
        openBrowser: async (url) => {
          opened.push(url);
          return browser;
        },
        windowsNetstat: async () => netstat,
      },
    };
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    await new Promise<void>((done) => (busy ? busy.close(() => done()) : done()));
    busy = null;
    removeBundles(installRoot);
    t.cleanup();
  });

  async function setup(args: string[], io = fakeIo(), context: InstallContext = ctx) {
    const code = await run(["setup", ...args], io.io, context);
    return { code, text: io.text(), io };
  }
  async function startHubCore(): Promise<void> {
    core = startCore(t.stateDir, offset);
    await waitForMeta(BASE_API + offset, core);
  }
  const currentVersion = () => readCurrent(installRoot)?.version ?? null;

  it("stops with a how-to when Claude Code is missing, and changes nothing", async () => {
    writeConfig(t, { claudeBin: join(t.root, "no-claude") });
    const before = tree(t.home);
    const result = await setup(["--yes"]);
    expect(result.code).toBe(1);
    expect(result.text).toContain("https://code.claude.com/docs/en/setup");
    expect(result.text).toContain("run this same command again");
    expect(result.text).toContain("nothing changed");
    expect(tree(t.home)).toEqual(before);
    expect(currentVersion()).toBeNull();
  });

  it("sets up end to end: warns when signed out, keeps our own ports, opens the browser", async () => {
    signedOut = true;
    await startHubCore();
    const result = await setup(["--yes"]);
    expect(result.code, result.text).toBe(0);
    expect(result.text).toContain("Setting up agent-hub 9.9.9.");
    expect(result.text).toContain("Claude Code found:");
    expect(result.text).toContain("Warning: Claude Code is not signed in.");
    expect(result.text).toContain("held by this hub's own core");
    expect(currentVersion()).toBe("9.9.9");
    expect(existsSync(t.plist)).toBe(true);
    expect(result.text).toContain(`runs at http://localhost:${BASE_API + offset}.`);
    expect(opened).toHaveLength(1);
    // The one-time address is never printed without a TTY.
    expect(result.text).not.toContain(opened[0]);
    expect(result.text).toContain("Opened the hub in your browser");
    // The link is not on PATH in the test: the full command is named.
    expect(result.text).toContain(`${t.link}`);
  });

  it("says the next step and keeps the address to itself when no browser opens (no TTY)", async () => {
    browser = false;
    await startHubCore();
    const result = await setup(["--yes"]);
    expect(result.code, result.text).toBe(0);
    expect(opened).toHaveLength(1);
    expect(result.text).not.toContain(opened[0]);
    expect(result.text).toContain(`Next step: ${t.link} pair`);
  });

  it("prints the address with a TTY when no browser opens; --no-open asks for no code", async () => {
    browser = false;
    await startHubCore();
    const tty = await setup(["--yes"], fakeIo({ tty: true }));
    expect(tty.code).toBe(0);
    expect(tty.text).toContain(opened[0] as string);
    opened.length = 0;
    const again = await setup(["--yes", "--no-open"], fakeIo({ tty: true }), {
      ...ctx,
      setupHost: { ...ctx.setupHost, portFree: async () => true },
    });
    expect(again.code, again.text).toBe(0);
    expect(opened).toHaveLength(0);
    expect(again.text).toContain("Next step:");
  });

  it("puts `current` back when the user says no, or when the install fails", async () => {
    await startHubCore();
    const no = await setup([], fakeIo({ tty: true, answers: ["n"] }));
    expect(no.code).toBe(1);
    expect(no.text).toContain("is removed again");
    expect(currentVersion()).toBeNull();
    expect(existsSync(t.plist)).toBe(false);

    activate(other);
    writeFileSync(t.mcpAddFails, "");
    const failed = await setup(["--yes"]);
    expect(failed.code).toBe(1);
    // Install wrote already (the service definition and the MCP entry name `current`): it stays
    // on the new version, the service is tried again, and the user is told to run it again.
    expect(failed.text).toContain("stays on version 9.9.9");
    expect(failed.text).toContain("run the same command again");
    expect(failed.text).toContain("service");
    expect(currentVersion()).toBe("9.9.9");
    expect(opened).toHaveLength(0);
  });

  it("a database this version cannot open stops the setup before `current` moves", async () => {
    activate(other);
    mkdirSync(t.stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(t.stateDir, "hub.db"), "");
    const before = tree(t.home);
    const stubbed: InstallContext = {
      ...ctx,
      updateParts: { checkStore: async () => ({ code: "migration" }) },
    };
    const result = await setup(["--yes"], fakeIo(), stubbed);
    expect(result.code).toBe(1);
    expect(result.text).toContain("newer than this version");
    expect(result.text).toContain("nothing changed");
    expect(currentVersion()).toBe("9.9.8");
    expect(tree(t.home)).toEqual(before);
  });

  it("takes over from an older current the same way", async () => {
    activate(other);
    await startHubCore();
    const result = await setup(["--yes"]);
    expect(result.code, result.text).toBe(0);
    expect(currentVersion()).toBe("9.9.9");
  });

  it("running again for the version that is current and running changes nothing", async () => {
    activate(bundle);
    mkdirSync(t.stateDir, { recursive: true, mode: 0o700 });
    const main = join(
      installRoot,
      "current",
      "node_modules",
      "@agent-hub",
      "core",
      "dist",
      "main.js",
    );
    const child = spawn(join(installRoot, "current", "node", "bin", "node"), [main], {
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
    const exit = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
    core = { child, home: t.stateDir, exit, stderr: () => stderr };
    await waitForMeta(BASE_API + offset, core);
    const calls = readCalls(t);
    const result = await setup(["--yes"]);
    expect(result.code, result.text).toBe(0);
    expect(result.text).toContain("already installed and running");
    expect(readCalls(t)).toEqual(calls);
    expect(existsSync(t.plist)).toBe(false);
    expect(opened).toHaveLength(1);
  });

  describe("ports", () => {
    function hold(port: number, answer = ""): Promise<void> {
      busy = createHttpServer((_request, response) => {
        response.setHeader("content-type", "application/json");
        response.end(answer);
      });
      return new Promise((done) => busy?.listen(port, "127.0.0.1", () => done()));
    }
    const config = () => JSON.parse(readFileSync(join(t.stateDir, "config.json"), "utf8"));

    /** Starts the dev core as soon as the setup has written its ports (it reads them at start). */
    function startCoreWhenPortsWritten(): void {
      const timer = setInterval(() => {
        try {
          if (config().apiPort === undefined || core !== null) return;
          clearInterval(timer);
          core = startCore(t.stateDir, offset);
        } catch {
          // not written yet
        }
      }, 20);
      setTimeout(() => clearInterval(timer), 20_000);
    }

    it("takes the next free pair when 47800 is held by another hub, and writes it down", async () => {
      // Another hub answers /api/meta there too (the Windows one seen from WSL): it is not ours.
      await hold(BASE_API + offset, JSON.stringify({ coreVersion: "1.0.0" }));
      startCoreWhenPortsWritten();
      const result = await setup(["--yes"]);
      expect(result.code, result.text).toBe(0);
      expect(result.text).toContain(
        `using ${BASE_API + 10 + offset} and ${BASE_API + 11 + offset}`,
      );
      expect(config()).toMatchObject({ claudeBin: t.claude, apiPort: 47810, hookPort: 47811 });
      expect(readdirBackups().length).toBeGreaterThanOrEqual(1);
      expect(result.text).toContain(`runs at http://localhost:${BASE_API + 10 + offset}.`);
    });

    function readdirBackups(): string[] {
      const dir = join(t.stateDir, "backup");
      return existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith("config.")) : [];
    }

    it("looks at the Windows side in WSL (netstat text)", async () => {
      netstat = [
        "Active Connections",
        "",
        "  Proto  Local Address          Foreign Address        State",
        `  TCP    0.0.0.0:${BASE_API + offset}        0.0.0.0:0              LISTENING`,
        `  TCP    127.0.0.1:50000       127.0.0.1:${BASE_API + 10 + offset}  ESTABLISHED`,
        "",
      ].join("\r\n");
      startCoreWhenPortsWritten();
      const result = await setup(["--yes"]);
      expect(result.code, result.text).toBe(0);
      expect(config().apiPort).toBe(47810);
    });

    it("keeps the ports of an existing config", async () => {
      writeConfig(t, { apiPort: 47820, hookPort: 47821 });
      await hold(BASE_API + offset);
      const before = readFileSync(join(t.stateDir, "config.json"), "utf8");
      const result = await setup([], fakeIo({ tty: true, answers: ["n"] }));
      expect(result.text).toContain("keeping the ones already chosen");
      expect(readFileSync(join(t.stateDir, "config.json"), "utf8")).toBe(before);
    });

    it("stops when no pair is free", async () => {
      const result = await setup(["--yes"], fakeIo(), {
        ...ctx,
        setupHost: { ...ctx.setupHost, portFree: async () => false },
      });
      expect(result.code).toBe(1);
      expect(result.text).toContain("no free pair of ports");
      expect(currentVersion()).toBeNull();
    });
  });

  it("parses the listening ports of Windows' netstat", () => {
    expect([
      ...parseNetstat(
        "  TCP    0.0.0.0:135   0.0.0.0:0   LISTENING   1\r\n  TCP    [::]:47800   [::]:0   LISTENING   2\r\n  UDP    0.0.0.0:5353   *:*\r\n  TCP    10.0.0.2:1   1.1.1.1:443   ESTABLISHED\r\n",
      ),
    ]).toEqual([135, 47800]);
  });

  it("a checkout is told to use install", async () => {
    const result = await setup(["--yes"], fakeIo(), testContext(t, offset));
    expect(result.code).toBe(1);
    expect(result.text).toContain("use agent-hub install");
  });

  it("refuses an unknown option", async () => {
    const result = await setup(["--now"]);
    expect(result.code).toBe(2);
  });

  it("FB-105: fetches the missing SDK before the sign-in check; without it nothing changes", async () => {
    const from = join(t.root, "sdk");
    mkdirSync(from);
    leaveOutSdk(bundle, from);
    let seen: boolean | null = null;
    const context: InstallContext = {
      ...ctx,
      env: { ...ctx.env, AGENT_HUB_NPM_REGISTRY: "http://127.0.0.1:1" },
      setupInputs: {
        claude: {
          signedOutCheck: async () => {
            seen = hasSdk(bundle.dir);
            return false;
          },
        },
      },
    };
    const before = tree(t.home);
    const failed = await setup(["--yes"], fakeIo(), context);
    expect(failed.code).toBe(1);
    expect(failed.text).toContain("nothing changed");
    expect(failed.text).toContain(join(installRoot, "npm", SDK_FILE));
    expect(seen).toBeNull();
    expect(currentVersion()).toBeNull();
    expect(tree(t.home)).toEqual(before);

    mkdirSync(join(installRoot, "npm"));
    copyFileSync(join(from, SDK_FILE), join(installRoot, "npm", SDK_FILE));
    await startHubCore();
    const done = await setup(["--yes"], fakeIo(), context);
    expect(done.code, done.text).toBe(0);
    expect(done.text).toContain("Anthropic's terms");
    expect(seen).toBe(true);
  });
});
