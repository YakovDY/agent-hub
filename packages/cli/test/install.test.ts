/**
 * Story 1.6 criteria 1–8 end to end through `run()`, on a temp `HOME` with the recording
 * `launchctl` stub. Success paths start a dev core on the temp state dir first (preflight then
 * sees the ports held by our core); the stub's `bootout` stops nothing, so the core is
 * stopped before every uninstall.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, join } from "node:path";
import type { ProviderSetup } from "@agent-hub/contract/provider/setup";
import { isAgentHubGroup, readEvents } from "@agent-hub/provider-claude/setup/settings-block";
import { afterEach, beforeEach, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import {
  BASE_API,
  type CoreProcess,
  startCore,
  stopCore,
  waitForMeta,
} from "../../core/test/support/core-process.ts";
import type { InstallContext } from "../src/install/context.ts";
import { defaultLoader, type SetupLoader } from "../src/install/providers.ts";
import { run } from "../src/main.ts";
import {
  createTempHome,
  EVENTS_PATH,
  FOREIGN_SETTINGS,
  fakeIo,
  freeInstallOffset,
  modeOf,
  readCalls,
  readClaudeCalls,
  SHIM_SOURCE,
  type TempHome,
  testContext,
  tree,
  withClaudeInputs,
  writeConfig,
} from "./install-support.ts";

const gated = posixOnly("launchctl stub, plist and shell stubs");

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const uid = process.getuid?.() ?? 0;
const RULE = "mcp__agent-hub__share_artifact";

gated.describe("agent-hub install and uninstall", { timeout: 120_000 }, () => {
  let t: TempHome;
  let offset: number;
  let core: CoreProcess | null = null;
  let ctx: InstallContext;
  let events: string[];
  let shim: string;

  beforeEach(async () => {
    t = createTempHome();
    offset = await freeInstallOffset();
    writeConfig(t);
    ctx = testContext(t, offset);
    events = readEvents(EVENTS_PATH).map((e) => e.event);
    shim = join(t.stateDir, "bin", "agent-hub-hook");
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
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
  async function cli(args: string[], options: { tty?: boolean; answers?: string[] } = {}) {
    const io = fakeIo(options);
    const code = await run(args, io.io, ctx);
    return { code, io, text: io.text() };
  }
  function writeSettings(text: string, mode = 0o644): void {
    mkdirSync(dirname(t.settings), { recursive: true });
    writeFileSync(t.settings, text, { mode });
    // The umask would otherwise trim the mode: the fixture's mode must not depend on it.
    chmodSync(t.settings, mode);
  }
  function settingsJson(): Record<string, unknown> & { hooks: Record<string, unknown[]> } {
    return JSON.parse(readFileSync(t.settings, "utf8"));
  }
  function manifest(): Record<string, unknown> {
    return JSON.parse(readFileSync(join(t.stateDir, "install-manifest.json"), "utf8"));
  }
  function ourGroups(settings: { hooks?: Record<string, unknown[]> }): Array<[string, unknown]> {
    return Object.entries(settings.hooks ?? {}).flatMap(([event, groups]) =>
      groups.filter((g) => isAgentHubGroup(g, shim)).map((g): [string, unknown] => [event, g]),
    );
  }
  async function installWithCore(args: string[] = ["--yes"]) {
    await startHubCore();
    const result = await cli(["install", ...args]);
    expect(result.code, result.text).toBe(0);
    return result;
  }

  it("criterion 1: --dry-run prints every change and changes nothing", async () => {
    writeSettings(FOREIGN_SETTINGS);
    const before = tree(t.root);
    const { code, text } = await cli(["install", "--dry-run"]);
    expect(code, text).toBe(0);
    for (const event of events) expect(text).toContain(event);
    expect(text).toContain(t.settings);
    expect(text).toContain(join(t.stateDir, "backup", "claude-settings.<UTC>.json"));
    for (const file of [
      "hook.token",
      "config.json",
      "bin/agent-hub-hook",
      "install-manifest.json",
    ]) {
      expect(text).toContain(join(t.stateDir, file));
    }
    expect(text).toContain(t.plist);
    expect(text).toContain(`launchctl bootout gui/${uid}/local.agent-hub.core`);
    expect(text).toContain(`launchctl bootstrap gui/${uid} ${t.plist}`);
    expect(text).toContain(`${t.link} -> ${ctx.cliBin}`);
    expect(text).toContain(`allow rule ${RULE} in permissions.allow (add)`);
    expect(text).toContain(
      `mcp add --scope user agent-hub -- ${process.execPath} ${t.mcpShareMain} (add)`,
    );
    expect(text).toContain("nothing changed");
    expect(tree(t.root)).toEqual(before);
    expect(readCalls(t)).toEqual([]);
    expect(readClaudeCalls(t)).toEqual(["mcp get agent-hub"]);
  });

  it("criterion 1: on a TTY it asks y/N, and 'n' changes nothing (exit 1)", async () => {
    const before = tree(t.root);
    const { code, io, text } = await cli(["install"], { tty: true, answers: ["n"] });
    expect(code).toBe(1);
    expect(io.questions).toEqual(["Proceed? [y/N] "]);
    expect(text).toContain("agent-hub install plan");
    expect(tree(t.root)).toEqual(before);
  });

  it("criterion 1: without --yes and without a TTY it prints the plan and exits 1", async () => {
    const before = tree(t.root);
    const { code, io, text } = await cli(["install"]);
    expect(code).toBe(1);
    expect(io.questions).toEqual([]);
    expect(text).toContain("agent-hub install plan");
    expect(text).toContain("--yes");
    expect(tree(t.root)).toEqual(before);
  });

  it("criterion 2: each failing preflight check is named and nothing changes", async () => {
    const failing = join(t.root, "stub", "claude-broken");
    writeFileSync(failing, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const cases: Array<{
      check: string;
      setup: () => Promise<(() => Promise<void>) | undefined> | undefined;
      ctx?: Partial<InstallContext>;
    }> = [
      { check: "node", setup: () => undefined, ctx: { nodeVersion: "v25.9.0" } },
      {
        check: "claudeBin",
        setup: () => {
          writeConfig(t, { claudeBin: failing });
          return undefined;
        },
      },
      { check: "core", setup: () => undefined, ctx: { coreMain: join(t.root, "missing.js") } },
      {
        check: "ports",
        setup: async () => {
          // Another program: accepts connections and never answers HTTP.
          const sockets = new Set<Socket>();
          const server: Server = createServer((socket) => {
            sockets.add(socket);
            socket.on("error", () => {});
          });
          // Another test of the same run may have taken the port since `beforeEach` picked it
          // : pick again then.
          for (let attempt = 0; ; attempt += 1) {
            const bound = await new Promise<boolean>((resolve) => {
              server.once("error", () => resolve(false));
              server.listen({ port: BASE_API + offset, host: "127.0.0.1" }, () => resolve(true));
            });
            if (bound) break;
            if (attempt >= 5) throw new Error("no free port for the ports case");
            offset = await freeInstallOffset();
            ctx = testContext(t, offset);
          }
          return () =>
            new Promise<void>((resolve) => {
              for (const socket of sockets) socket.destroy();
              server.close(() => resolve());
            });
        },
      },
      {
        check: "link",
        setup: () => {
          mkdirSync(dirname(t.link), { recursive: true });
          writeFileSync(t.link, "#!/bin/sh\n");
          return undefined;
        },
      },
      {
        check: "settings",
        setup: () => {
          writeSettings("{ not json");
          return undefined;
        },
      },
    ];
    for (const c of cases) {
      writeConfig(t);
      rmSync(t.link, { force: true });
      rmSync(dirname(t.settings), { recursive: true, force: true });
      const teardown = await c.setup();
      const before = tree(t.root);
      const io = fakeIo();
      const code = await run(["install", "--yes"], io.io, { ...ctx, ...c.ctx });
      await teardown?.();
      expect(code, c.check).toBe(1);
      expect(io.text(), c.check).toContain(`preflight check "${c.check}" failed`);
      expect(io.text(), c.check).toContain("nothing changed");
      expect(tree(t.root), c.check).toEqual(before);
      expect(readCalls(t), c.check).toEqual([]);
    }
  });

  it("criteria 3–5: an approved install sets up the state dir, hook block, plist and launchctl", async () => {
    writeSettings(FOREIGN_SETTINGS, 0o644);
    const { text } = await installWithCore();
    expect(text).toContain("Next step: agent-hub pair");

    // Criterion 3: state dir.
    expect(modeOf(t.stateDir)).toBe(0o700);
    for (const dir of ["bin", "logs", "backup"]) {
      expect(lstatSync(join(t.stateDir, dir)).isDirectory()).toBe(true);
    }
    const token = join(t.stateDir, "hook.token");
    expect(readFileSync(token, "utf8")).toMatch(/^Authorization: Bearer [A-Za-z0-9_-]{43}\n$/);
    expect(modeOf(token)).toBe(0o600);
    // FB-49 P6: the explicit provider form; the user's own keys stay; the old file is backed up.
    expect(JSON.parse(readFileSync(join(t.stateDir, "config.json"), "utf8"))).toEqual({
      claudeBin: t.claude,
      configVersion: 2,
      providers: ["@agent-hub/provider-claude"],
      providerOptions: { claude: { claudeBin: t.claude } },
    });
    const backedUp = readdirSync(join(t.stateDir, "backup")).filter((name) =>
      name.startsWith("config."),
    );
    expect(backedUp).toHaveLength(1);
    expect(
      JSON.parse(readFileSync(join(t.stateDir, "backup", String(backedUp[0])), "utf8")),
    ).toEqual({ claudeBin: t.claude });
    expect(readFileSync(shim).equals(readFileSync(SHIM_SOURCE))).toBe(true);
    expect(modeOf(shim)).toBe(0o755);
    expect(lstatSync(t.link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(t.link)).toBe(ctx.cliBin);

    // Criterion 4: hook block without touching others.
    const foreign = JSON.parse(FOREIGN_SETTINGS);
    const settings = settingsJson();
    expect(modeOf(t.settings)).toBe(0o644);
    expect(Object.keys(settings)).toEqual(Object.keys(foreign));
    for (const key of ["model", "statusLine"]) {
      expect(settings[key]).toEqual(foreign[key]);
    }
    // E02 story 6: the share tool's allow rule appended once, the rest of permissions kept.
    expect(settings.permissions).toEqual({
      ...foreign.permissions,
      allow: [...foreign.permissions.allow, RULE],
    });
    for (const [event, groups] of Object.entries(foreign.hooks as Record<string, unknown[]>)) {
      expect(settings.hooks[event]?.slice(0, groups.length)).toEqual(groups);
    }
    const ours = ourGroups(settings);
    expect(ours.map(([event]) => event).sort()).toEqual([...events].sort());
    expect(settings.hooks.PreToolUse?.at(-1)).toEqual({
      hooks: [
        {
          type: "command",
          command: `${shim} PreToolUse 3 ${t.stateDir}`,
          async: true,
          timeout: 10,
        },
      ],
    });
    // E04 (AD-70): the async subagent events, after the foreign `SubagentStop` group.
    for (const event of ["SubagentStart", "SubagentStop"]) {
      expect(settings.hooks[event]?.at(-1), event).toEqual({
        hooks: [
          {
            type: "command",
            command: `${shim} ${event} 3 ${t.stateDir}`,
            async: true,
            timeout: 10,
          },
        ],
      });
    }
    expect(settings.hooks.PermissionRequest?.at(-1)).toEqual({
      hooks: [
        {
          type: "command",
          command: `${shim} PermissionRequest 86400 ${t.stateDir}`,
          timeout: 86400,
        },
      ],
    });
    expect(readFileSync(t.settings, "utf8")).toBe(`${JSON.stringify(settings, null, 2)}\n`);

    const m = manifest();
    expect(modeOf(join(t.stateDir, "install-manifest.json"))).toBe(0o600);
    expect(m).toMatchObject({
      version: "0.1.0",
      preSha256: sha(FOREIGN_SETTINGS),
      postSha256: sha(readFileSync(t.settings)),
      settingsWasAbsent: false,
      claudeDirCreated: false,
      events,
      plistPath: t.plist,
      label: "local.agent-hub.core",
      service: { kind: "launchd", path: t.plist },
      mcpServerAdded: true,
      allowRuleAdded: true,
      claudeBin: t.claude,
    });
    expect(Number.isNaN(Date.parse(String(m.installedAt)))).toBe(false);
    const backup = String(m.backupPath);
    expect(dirname(backup)).toBe(join(t.stateDir, "backup"));
    expect(backup).toMatch(/claude-settings\.\d{4}-\d\d-\d\dT[\d-]+\.\d{3}Z\.json$/);
    expect(readFileSync(backup, "utf8")).toBe(FOREIGN_SETTINGS);
    expect(modeOf(backup)).toBe(0o600);

    // Criterion 5: LaunchAgent and launchctl.
    // `plutil` is macOS-only: on other systems the XML position check below stands alone.
    if (process.platform === "darwin") {
      execFileSync("/usr/bin/plutil", ["-lint", t.plist]);
      const plist = JSON.parse(
        execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", t.plist], {
          encoding: "utf8",
        }),
      );
      expect(plist).toEqual({
        Label: "local.agent-hub.core",
        ProgramArguments: [process.execPath, t.coreMain],
        RunAtLoad: true,
        KeepAlive: true,
        // E02 story 3 criterion 3: launchd leaves the session hosts' groups alone.
        AbandonProcessGroup: true,
        ThrottleInterval: 10,
        EnvironmentVariables: {
          AGENT_HUB_HOME: t.stateDir,
          AGENT_HUB_PORT_OFFSET: String(offset),
          PATH: `${dirname(t.claude)}:/usr/bin:/bin:/usr/sbin:/sbin`,
        },
        StandardOutPath: join(t.stateDir, "logs", "launchd.out.log"),
        StandardErrorPath: join(t.stateDir, "logs", "launchd.err.log"),
      });
    }
    // Deterministic position: right after KeepAlive.
    expect(readFileSync(t.plist, "utf8")).toContain(
      "\t<key>KeepAlive</key>\n\t<true/>\n\t<key>AbandonProcessGroup</key>\n\t<true/>\n",
    );
    expect(readCalls(t)).toEqual([
      `bootout gui/${uid}/local.agent-hub.core`,
      `bootstrap gui/${uid} ${t.plist}`,
    ]);
    // Nothing of the plan's content beyond paths, events and hashes: no token in the output.
    expect(text).not.toContain(readFileSync(token, "utf8").trim().split(" ").at(-1));
  });

  it("criteria 6 and 7: a re-install is byte-identical; uninstall restores the bytes exactly", async () => {
    writeSettings(FOREIGN_SETTINGS, 0o640);
    await installWithCore();
    const settingsAfter = readFileSync(t.settings);
    const plistAfter = readFileSync(t.plist);
    const first = manifest();

    const again = await cli(["install", "--yes"]);
    expect(again.code, again.text).toBe(0);
    expect(readFileSync(t.settings).equals(settingsAfter)).toBe(true);
    expect(readFileSync(t.plist).equals(plistAfter)).toBe(true);
    expect(ourGroups(settingsJson())).toHaveLength(events.length);
    const second = manifest();
    expect(second.preSha256).toBe(first.preSha256);
    expect(second.backupPath).toBe(first.backupPath);
    expect(second.settingsWasAbsent).toBe(false);
    const backups = readdirSync(join(t.stateDir, "backup")).filter((f) =>
      f.startsWith("claude-settings."),
    );
    expect(backups).toHaveLength(2);

    await stopHubCore();
    const removed = await cli(["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(removed.text).toContain("restored exactly");
    expect(readFileSync(t.settings, "utf8")).toBe(FOREIGN_SETTINGS);
    expect(modeOf(t.settings)).toBe(0o640);
    expect(existsSync(t.plist)).toBe(false);
    expect(existsSync(t.link)).toBe(false);
    expect(existsSync(t.stateDir)).toBe(false);
    expect(readCalls(t).at(-1)).toBe(`bootout gui/${uid}/local.agent-hub.core`);
  });

  it("E03 criterion 7: the held PermissionRequest group is 86400 s, not async; foreign groups stay; uninstall restores the bytes", async () => {
    const foreignGroup = {
      matcher: "Bash",
      hooks: [{ type: "command", command: "/usr/local/bin/ask-me.sh", timeout: 30 }],
    };
    const text = JSON.stringify(
      { model: "opus", hooks: { PermissionRequest: [foreignGroup], Stop: [] } },
      null,
      4,
    );
    writeSettings(text, 0o644);
    await installWithCore();
    const settings = settingsJson();
    const groups = settings.hooks.PermissionRequest ?? [];
    expect(groups[0]).toEqual(foreignGroup);
    expect(groups).toHaveLength(2);
    expect(groups[1]).toEqual({
      hooks: [
        {
          type: "command",
          command: `${shim} PermissionRequest 86400 ${t.stateDir}`,
          timeout: 86400,
        },
      ],
    });
    expect(JSON.stringify(groups[1])).not.toContain("async");
    await stopHubCore();
    const removed = await cli(["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(readFileSync(t.settings, "utf8")).toBe(text);
  });

  it("FB-82 X2: on win32 the block is exec form, the Node shim is copied, and uninstall removes it", async () => {
    ctx = { ...ctx, platform: "win32" };
    writeSettings(FOREIGN_SETTINGS, 0o640);
    const dry = await cli(["install", "--dry-run"]);
    expect(dry.text).toContain(
      `${process.execPath} ${shim}.mjs <Event> <maxTimeSec> ${t.stateDir}`,
    );
    expect(dry.text).toContain(`${shim}.mjs (0755): copy of`);
    await installWithCore();
    expect(existsSync(`${shim}.mjs`)).toBe(true);
    expect(existsSync(shim)).toBe(false);
    expect(modeOf(`${shim}.mjs`)).toBe(0o755);
    const groups = ourGroups(settingsJson());
    expect(groups).toHaveLength(events.length);
    const held = settingsJson().hooks.PermissionRequest?.find((g) => isAgentHubGroup(g, shim)) as {
      hooks: Array<Record<string, unknown>>;
    };
    expect(held.hooks[0]).toEqual({
      type: "command",
      command: process.execPath,
      args: [`${shim}.mjs`, "PermissionRequest", "86400", t.stateDir],
      timeout: 86400,
    });
    const again = await cli(["install", "--yes"]);
    expect(again.code, again.text).toBe(0);
    expect(ourGroups(settingsJson())).toHaveLength(events.length);
    await stopHubCore();
    const removed = await cli(["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(readFileSync(t.settings, "utf8")).toBe(FOREIGN_SETTINGS);
    expect(existsSync(t.stateDir)).toBe(false);
  });

  it("criterion 8: install adds the MCP server and allow rule once; a repeat changes nothing; uninstall removes both", async () => {
    writeSettings(FOREIGN_SETTINGS);
    const first = await installWithCore();
    expect(first.text).toContain("MCP server: agent-hub added at user scope");
    const add = `mcp add --scope user agent-hub -- ${process.execPath} ${t.mcpShareMain}`;
    expect(readClaudeCalls(t)).toEqual(["mcp get agent-hub", add]);
    expect(
      (settingsJson().permissions as { allow: string[] }).allow.filter((r) => r === RULE),
    ).toHaveLength(1);
    expect(manifest()).toMatchObject({ mcpServerAdded: true, allowRuleAdded: true });
    const settingsAfter = readFileSync(t.settings);

    const again = await cli(["install", "--yes"]);
    expect(again.code, again.text).toBe(0);
    expect(again.text).toContain("already registered");
    expect(readClaudeCalls(t)).toEqual(["mcp get agent-hub", add, "mcp get agent-hub"]);
    expect(readFileSync(t.settings).equals(settingsAfter)).toBe(true);
    expect(manifest()).toMatchObject({ mcpServerAdded: true, allowRuleAdded: true });

    await stopHubCore();
    const removed = await cli(["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(removed.text).toContain("MCP server: agent-hub removed");
    expect(readClaudeCalls(t).at(-1)).toBe("mcp remove --scope user agent-hub");
    expect(existsSync(t.mcpState)).toBe(false);
    expect(readFileSync(t.settings, "utf8")).toBe(FOREIGN_SETTINGS);
    // Claude Code's own config is never written by the installer.
    expect(existsSync(join(t.home, ".claude.json"))).toBe(false);
  });

  it("criterion 8: an allow rule the user already had is not added twice and stays after uninstall", async () => {
    const own = JSON.parse(FOREIGN_SETTINGS);
    own.permissions.allow.push(RULE);
    const text = `${JSON.stringify(own, null, 4)}\n`;
    writeSettings(text);
    const { text: plan } = await cli(["install", "--dry-run"]);
    expect(plan).toContain(`allow rule ${RULE} in permissions.allow (keep: already there)`);
    await installWithCore();
    expect((settingsJson().permissions as { allow: string[] }).allow).toEqual([
      "Bash(git status)",
      RULE,
    ]);
    expect(manifest()).toMatchObject({ allowRuleAdded: false, mcpServerAdded: true });

    // A foreign edit forces the semantic path: the user's rule still stays.
    const edited = settingsJson() as Record<string, unknown>;
    edited.theme = "dark";
    writeFileSync(t.settings, `${JSON.stringify(edited, null, 2)}\n`);
    await stopHubCore();
    const removed = await cli(["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(removed.text).toContain("restored semantically");
    expect(settingsJson()).toEqual({ ...own, theme: "dark" });
  });

  it("criterion 8: the semantic restore strips the rule install added, and empty containers", async () => {
    writeSettings('{"model": "opus"}');
    await installWithCore();
    expect(settingsJson().permissions).toEqual({ allow: [RULE] });
    const edited = settingsJson() as Record<string, unknown>;
    edited.theme = "dark";
    writeFileSync(t.settings, `${JSON.stringify(edited, null, 2)}\n`);
    await stopHubCore();
    const removed = await cli(["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(removed.text).toContain("restored semantically");
    expect(settingsJson()).toEqual({ model: "opus", theme: "dark" });
  });

  it("criterion 8: a re-install after a foreign edit keeps the rule ours; uninstall strips it", async () => {
    writeSettings('{"model": "opus"}');
    await installWithCore();
    const edited = settingsJson() as Record<string, unknown>;
    edited.theme = "dark";
    writeFileSync(t.settings, `${JSON.stringify(edited, null, 2)}\n`);
    const again = await cli(["install", "--yes"]);
    expect(again.code, again.text).toBe(0);
    expect(manifest()).toMatchObject({ allowRuleAdded: true });
    await stopHubCore();
    const removed = await cli(["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(settingsJson()).toEqual({ model: "opus", theme: "dark" });
  });

  it("criterion 8: a foreign agent-hub MCP server fails preflight and nothing changes", async () => {
    writeSettings(FOREIGN_SETTINGS);
    writeFileSync(t.mcpState, "agent-hub:\n  Command: /usr/local/bin/other-server\n");
    const before = tree(t.root);
    const { code, text } = await cli(["install", "--yes"]);
    expect(code).toBe(1);
    expect(text).toContain('preflight check "mcpServer" failed');
    expect(text).toContain("nothing changed");
    expect(tree(t.root)).toEqual(before);
    expect(readClaudeCalls(t)).toEqual(["mcp get agent-hub"]);
    expect(readCalls(t)).toEqual([]);
  });

  it("criterion 8: a missing built share server fails preflight", async () => {
    const before = tree(t.root);
    const missing = join(t.root, "missing-mcp-share.js");
    const io = fakeIo();
    const code = await run(
      ["install", "--yes"],
      io.io,
      withClaudeInputs(ctx, { mcpShareMain: missing }),
    );
    expect(code).toBe(1);
    expect(io.text()).toContain('preflight check "mcpShare" failed');
    expect(tree(t.root)).toEqual(before);
  });

  it("FB-49 P10: a connected package whose setup cannot load fails preflight; doctor cannot run", async () => {
    writeConfig(t, {
      configVersion: 2,
      providers: ["@agent-hub/provider-claude", "@agent-hub/no-such-provider"],
    });
    const before = tree(t.root);
    const install = fakeIo();
    expect(await run(["install", "--yes"], install.io, ctx)).toBe(1);
    expect(install.text()).toContain('preflight check "providers" failed');
    expect(install.text()).toContain("@agent-hub/no-such-provider/setup cannot be loaded");
    expect(install.text()).toContain("nothing changed");
    expect(tree(t.root)).toEqual(before);
    expect(readCalls(t)).toEqual([]);
    const doctor = fakeIo();
    expect(await run(["doctor", "--json"], doctor.io, ctx)).toBe(2);
    expect(doctor.text()).toContain("agent-hub doctor: cannot run:");
    expect(doctor.text()).toContain("@agent-hub/no-such-provider/setup cannot be loaded");
  });

  it("FB-49 P10: uninstall undoes the setups the manifest names, even when the config dropped Claude", async () => {
    writeSettings(FOREIGN_SETTINGS);
    await installWithCore();
    await stopHubCore();
    expect(manifest().setups).toEqual(["@agent-hub/provider-claude"]);
    writeFileSync(
      join(t.stateDir, "config.json"),
      `${JSON.stringify({ configVersion: 2, providers: [] })}\n`,
    );
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(text).toContain("restored exactly");
    expect(readFileSync(t.settings, "utf8")).toBe(FOREIGN_SETTINGS);
  });

  it("FB-49 P10: a pre-P10 manifest (no setups key) still uninstalls through Claude", async () => {
    writeSettings(FOREIGN_SETTINGS);
    await installWithCore();
    await stopHubCore();
    const path = join(t.stateDir, "install-manifest.json");
    const { setups: _setups, ...legacy } = manifest();
    writeFileSync(path, `${JSON.stringify(legacy, null, 2)}\n`);
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(text).toContain("restored exactly");
    expect(readFileSync(t.settings, "utf8")).toBe(FOREIGN_SETTINGS);
  });

  it("FB-49 P10: a recorded setup that cannot load keeps the manifest and the state dir", async () => {
    writeSettings("{}");
    await installWithCore();
    await stopHubCore();
    const path = join(t.stateDir, "install-manifest.json");
    writeFileSync(
      path,
      `${JSON.stringify({ ...manifest(), setups: ["@agent-hub/no-such-provider"] }, null, 2)}\n`,
    );
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(1);
    expect(text).toContain("@agent-hub/no-such-provider/setup cannot be loaded");
    expect(text).toContain("the manifest and the state dir stay");
    expect(text).toContain("partly uninstalled");
    expect(text).not.toContain("agent-hub is uninstalled.");
    expect(readFileSync(path, "utf8")).toContain("no-such-provider");
  });

  it("FB-49 P10: no readable manifest and a Claude setup that cannot load keeps the state dir and backups", async () => {
    writeSettings(FOREIGN_SETTINGS);
    await installWithCore();
    await stopHubCore();
    writeFileSync(join(t.stateDir, "install-manifest.json"), "not json");
    const backups = tree(join(t.stateDir, "backup"));
    const installed = readFileSync(t.settings, "utf8");
    const io = fakeIo();
    const code = await run(["uninstall", "--yes"], io.io, {
      ...ctx,
      setupLoader: async () => {
        throw new Error("unbuilt");
      },
    });
    expect(code, io.text()).toBe(1);
    expect(io.text()).toContain("partly uninstalled");
    expect(tree(join(t.stateDir, "backup"))).toEqual(backups);
    expect(readFileSync(t.settings, "utf8")).toBe(installed);
  });

  it("FB-49 P10: no readable manifest and a config without Claude still strips Claude's hooks", async () => {
    writeSettings(FOREIGN_SETTINGS);
    await installWithCore();
    await stopHubCore();
    writeFileSync(join(t.stateDir, "install-manifest.json"), "not json");
    writeFileSync(
      join(t.stateDir, "config.json"),
      `${JSON.stringify({ configVersion: 2, providers: [] })}\n`,
    );
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(readFileSync(t.settings, "utf8")).not.toContain("agent-hub-hook");
  });

  it("FB-49 P10: a re-install that fails in one setup keeps that setup's recorded fields", async () => {
    writeSettings(FOREIGN_SETTINGS);
    await installWithCore();
    await stopHubCore();
    const before = manifest();
    const configPath = join(t.stateDir, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    writeFileSync(
      configPath,
      `${JSON.stringify({ ...config, providers: ["x-plugin", "@agent-hub/provider-claude"] })}\n`,
    );
    const setupLoader: SetupLoader = async (specifier) => {
      const claude = (await defaultLoader("@agent-hub/provider-claude")) as {
        default: ProviderSetup;
      };
      const fake: ProviderSetup =
        specifier === "x-plugin"
          ? {
              ...claude.default,
              id: "x-plugin",
              preflight: async () => ({ checks: [], state: null }),
              plan: () => [],
              install: async (_ctx, _state, _flags, io) => io.record({ xField: true }),
            }
          : {
              ...claude.default,
              install: async () => {
                throw new Error("edited meanwhile");
              },
            };
      return { default: fake };
    };
    const io = fakeIo();
    expect(await run(["install", "--yes"], io.io, { ...ctx, setupLoader }), io.text()).toBe(1);
    expect(io.text()).toContain("edited meanwhile");
    expect(manifest()).toMatchObject({
      xField: true,
      preSha256: before.preSha256,
      postSha256: before.postSha256,
      backupPath: before.backupPath,
      allowRuleAdded: before.allowRuleAdded,
      mcpServerAdded: before.mcpServerAdded,
    });
    const removed = await cli(["uninstall", "--yes"]);
    expect(removed.text).toContain("restored exactly");
    expect(readFileSync(t.settings, "utf8")).toBe(FOREIGN_SETTINGS);
  });

  it("FB-49 P10: a re-install with Claude disconnected keeps Claude's manifest keys", async () => {
    writeSettings("{}");
    await installWithCore();
    await stopHubCore();
    const before = manifest();
    writeFileSync(
      join(t.stateDir, "config.json"),
      `${JSON.stringify({ configVersion: 2, providers: [] })}\n`,
    );
    const again = await cli(["install", "--yes"]);
    expect(again.code, again.text).toBe(1); // no core to answer /api/meta
    expect(manifest()).toMatchObject({
      setups: ["@agent-hub/provider-claude"],
      postSha256: before.postSha256,
      events: before.events,
    });
  });

  it("criterion 8: a failing mcp add exits 1 naming the step", async () => {
    writeSettings("{}");
    writeFileSync(t.mcpAddFails, "");
    const { code, text } = await cli(["install", "--yes"]);
    expect(code).toBe(1);
    expect(text).toContain("failed at MCP server: claude mcp add exited 1: add failed");
    expect(manifest()).toMatchObject({ mcpServerAdded: false, allowRuleAdded: true });
    expect(readCalls(t)).toEqual([]);
  });

  it("criterion 8: uninstall goes on when mcp remove fails, and skips it when install added nothing", async () => {
    writeSettings("{}");
    await installWithCore();
    await stopHubCore();
    rmSync(t.mcpState);
    const removed = await cli(["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(removed.text).toContain("claude mcp remove --scope user agent-hub exited 1");
    expect(removed.text).toContain("agent-hub is uninstalled.");
    expect(readFileSync(t.settings, "utf8")).toBe("{}");

    // An old manifest (no flags) removes nothing it did not add.
    writeConfig(t);
    writeSettings("{}");
    await installWithCore();
    await stopHubCore();
    const path = join(t.stateDir, "install-manifest.json");
    const old = manifest();
    delete old.mcpServerAdded;
    delete old.allowRuleAdded;
    delete old.claudeBin;
    writeFileSync(path, `${JSON.stringify(old, null, 2)}\n`);
    const calls = readClaudeCalls(t).length;
    const again = await cli(["uninstall", "--yes"]);
    expect(again.code, again.text).toBe(0);
    expect(again.text).toContain("MCP server: not added by install: leave");
    expect(readClaudeCalls(t)).toHaveLength(calls);
  });

  it("criterion 7: --keep-data keeps hub.db and backup/, the rest of the state dir goes", async () => {
    writeSettings("{}");
    await installWithCore();
    await stopHubCore();
    const { code, text } = await cli(["uninstall", "--yes", "--keep-data"]);
    expect(code, text).toBe(0);
    const left = readdirSync(t.stateDir).sort();
    expect(left).toContain("hub.db");
    expect(left).toContain("backup");
    expect(left.filter((name) => name !== "backup" && !name.startsWith("hub.db"))).toEqual([]);
    expect(readdirSync(join(t.stateDir, "backup")).some((f) => f.startsWith("claude-"))).toBe(true);
    expect(readFileSync(t.settings, "utf8")).toBe("{}");
  });

  it("criterion 8: after a foreign edit only the agent-hub groups go ('restored semantically')", async () => {
    writeSettings(FOREIGN_SETTINGS);
    await installWithCore();
    const edited = settingsJson();
    edited.hooks.Stop?.push({ hooks: [{ type: "command", command: "echo later" }] });
    edited.hooks.SessionStart?.unshift({ hooks: [{ type: "command", command: "echo hi" }] });
    (edited as Record<string, unknown>).theme = "dark";
    writeFileSync(t.settings, `${JSON.stringify(edited, null, 2)}\n`);

    await stopHubCore();
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(text).toContain("restored semantically");
    const expected = JSON.parse(FOREIGN_SETTINGS);
    expected.hooks.Stop.push({ hooks: [{ type: "command", command: "echo later" }] });
    expected.hooks.SessionStart = [{ hooks: [{ type: "command", command: "echo hi" }] }];
    expected.theme = "dark";
    const after = settingsJson();
    expect(after).toEqual(expected);
    expect(ourGroups(after)).toEqual([]);
    expect(existsSync(t.stateDir)).toBe(false);
  });

  it("uninstall without a manifest strips semantically and removes plist, link and state dir", async () => {
    writeSettings(FOREIGN_SETTINGS);
    await installWithCore();
    await stopHubCore();
    rmSync(join(t.stateDir, "install-manifest.json"));
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(text).toContain("restored semantically");
    // Without the manifest nothing says install added the allow rule: it stays (E02 story 6).
    const expected = JSON.parse(FOREIGN_SETTINGS);
    expected.permissions.allow.push(RULE);
    expect(settingsJson()).toEqual(expected);
    expect(existsSync(t.plist)).toBe(false);
    expect(existsSync(t.link)).toBe(false);
    expect(existsSync(t.stateDir)).toBe(false);
  });

  it("a legacy link to bin/agent-hub is re-pointed on install", async () => {
    writeSettings("{}");
    mkdirSync(dirname(t.link), { recursive: true });
    symlinkSync(join(dirname(ctx.cliBin), "agent-hub"), t.link);
    await installWithCore();
    expect(readlinkSync(t.link)).toBe(ctx.cliBin);
  });

  it("a legacy link to bin/agent-hub is removed on uninstall", async () => {
    writeSettings("{}");
    await installWithCore();
    await stopHubCore();
    rmSync(t.link, { force: true });
    symlinkSync(join(dirname(ctx.cliBin), "agent-hub"), t.link);
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(existsSync(t.link)).toBe(false);
  });

  it("a backup altered after install is not restored exactly (semantic strip instead)", async () => {
    writeSettings(FOREIGN_SETTINGS);
    await installWithCore();
    await stopHubCore();
    writeFileSync(String(manifest().backupPath), '{"tampered": true}\n');
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(text).toContain("restored semantically");
    expect(text).not.toContain("restored exactly");
    expect(settingsJson()).toEqual(JSON.parse(FOREIGN_SETTINGS));
  });

  it("uninstall leaves a state dir holding only common names (bin/, config.json) in place", async () => {
    writeSettings("{}");
    rmSync(t.stateDir, { recursive: true, force: true });
    mkdirSync(join(t.stateDir, "bin"), { recursive: true });
    writeFileSync(join(t.stateDir, "config.json"), "{}\n");
    writeFileSync(join(t.stateDir, "bin", "tool"), "keep\n");
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(text).toContain("holds no agent-hub file");
    expect(readFileSync(join(t.stateDir, "bin", "tool"), "utf8")).toBe("keep\n");
    expect(readFileSync(join(t.stateDir, "config.json"), "utf8")).toBe("{}\n");
  });

  it("uninstall without --yes and without a TTY prints the plan and changes nothing", async () => {
    writeSettings("{}");
    await installWithCore();
    await stopHubCore();
    const before = tree(t.root);
    const { code, text } = await cli(["uninstall"]);
    expect(code).toBe(1);
    expect(text).toContain("agent-hub uninstall plan");
    expect(text).toContain("restore the pre-install bytes");
    expect(tree(t.root)).toEqual(before);
  });

  for (const [name, fixture] of [
    ["absent", null],
    ["an empty object", "{}"],
    ["foreign hooks and keys", FOREIGN_SETTINGS],
  ] as const) {
    it(`round trip: settings.json ${name} is byte-identical after install then uninstall`, async () => {
      if (fixture !== null) writeSettings(fixture);
      await installWithCore();
      expect(ourGroups(settingsJson())).toHaveLength(events.length);
      const m = manifest();
      expect(m.settingsWasAbsent).toBe(fixture === null);
      expect(m.backupPath === null).toBe(fixture === null);
      expect(m.claudeDirCreated).toBe(fixture === null);
      if (fixture === null) expect(modeOf(t.settings)).toBe(0o600);

      await stopHubCore();
      const { code, text } = await cli(["uninstall", "--yes"]);
      expect(code, text).toBe(0);
      if (fixture === null) {
        expect(existsSync(t.settings)).toBe(false);
        expect(existsSync(dirname(t.settings))).toBe(false);
      } else {
        expect(readFileSync(t.settings, "utf8")).toBe(fixture);
      }
    });
  }

  it("a symlinked settings.json is edited at its target and the link stays", async () => {
    const target = join(t.home, "dotfiles", "claude-settings.json");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, FOREIGN_SETTINGS);
    mkdirSync(dirname(t.settings), { recursive: true });
    symlinkSync(target, t.settings);

    await installWithCore();
    expect(lstatSync(t.settings).isSymbolicLink()).toBe(true);
    expect(readlinkSync(t.settings)).toBe(target);
    expect(ourGroups(JSON.parse(readFileSync(target, "utf8")))).toHaveLength(events.length);
    expect(readFileSync(String(manifest().backupPath), "utf8")).toBe(FOREIGN_SETTINGS);

    await stopHubCore();
    const { code, text } = await cli(["uninstall", "--yes"]);
    expect(code, text).toBe(0);
    expect(lstatSync(t.settings).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe(FOREIGN_SETTINGS);
  });

  it("--rotate-token replaces hook.token; a plain re-install keeps it", async () => {
    await installWithCore();
    const token = join(t.stateDir, "hook.token");
    const first = readFileSync(token, "utf8");
    expect((await cli(["install", "--yes"])).code).toBe(0);
    expect(readFileSync(token, "utf8")).toBe(first);
    const rotated = await cli(["install", "--yes", "--rotate-token"]);
    expect(rotated.code, rotated.text).toBe(0);
    const second = readFileSync(token, "utf8");
    expect(second).not.toBe(first);
    expect(second).toMatch(/^Authorization: Bearer [A-Za-z0-9_-]{43}\n$/);
    expect(modeOf(token)).toBe(0o600);
  });

  it("criterion 5: when the core never answers, exit 1 names the launchd log and files stay", async () => {
    // No config.json: install creates it; claude comes from ~/.local/bin/claude.
    rmSync(t.stateDir, { recursive: true, force: true });
    mkdirSync(join(t.home, ".local", "bin"), { recursive: true });
    copyFileSync(t.claude, join(t.home, ".local", "bin", "claude"));
    ctx = testContext(t, offset, { metaTimeoutMs: 600 });
    writeSettings("{}");

    const { code, text } = await cli(["install", "--yes"]);
    expect(code).toBe(1);
    expect(text).toContain(join(t.stateDir, "logs", "launchd.err.log"));
    expect(existsSync(t.plist)).toBe(true);
    expect(ourGroups(settingsJson())).toHaveLength(events.length);
    expect(existsSync(join(t.stateDir, "install-manifest.json"))).toBe(true);
    expect(readlinkSync(t.link)).toBe(ctx.cliBin);
    // FB-49 P6: a new config is written in the explicit provider form.
    expect(JSON.parse(readFileSync(join(t.stateDir, "config.json"), "utf8"))).toEqual({
      configVersion: 2,
      providers: ["@agent-hub/provider-claude"],
    });
    expect(modeOf(join(t.stateDir, "config.json"))).toBe(0o600);
    const token = join(t.stateDir, "hook.token");
    expect(readFileSync(token, "utf8")).toMatch(/^Authorization: Bearer [A-Za-z0-9_-]{43}\n$/);
    expect(modeOf(token)).toBe(0o600);
    expect(readFileSync(t.plist, "utf8")).toContain(
      `<string>${join(t.home, ".local", "bin")}:/usr/bin:/bin:/usr/sbin:/sbin</string>`,
    );
    expect(readCalls(t)).toEqual([
      `bootout gui/${uid}/local.agent-hub.core`,
      `bootstrap gui/${uid} ${t.plist}`,
      // After the wait ran out: does the service report running?
      `print gui/${uid}/local.agent-hub.core`,
    ]);
  });

  it("rejects unknown options with usage (exit 2)", async () => {
    expect((await cli(["install", "--force"])).code).toBe(2);
    expect((await cli(["uninstall", "--force"])).code).toBe(2);
  });
});
