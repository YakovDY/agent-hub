/**
 * FB-82 X9: the service seam of the CLI. The manifest's `service` key, the Windows link, and
 * install / restart / uninstall through `run()` on an injected systemd, WSL or win32 host with a
 * recording tool runner (nothing real is started; a dev core on the temp home answers `/api/meta`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProviderSetup } from "@agent-hub/contract/provider/setup";
import type { ToolResult, ToolRunner } from "@agent-hub/platform/service";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import {
  BASE_API,
  type CoreProcess,
  startCore,
  stopCore,
  waitForMeta,
} from "../../core/test/support/core-process.ts";
import {
  defaultInstallContext,
  type InstallContext,
  installPaths,
} from "../src/install/context.ts";
import {
  cmdContent,
  isOurLink,
  linkPlanLine,
  linkProblemFor,
  makeLink,
} from "../src/install/link.ts";
import { readManifest } from "../src/install/manifest.ts";
import { defaultLoader, type SetupLoader } from "../src/install/providers.ts";
import { buildService } from "../src/install/service.ts";
import { run } from "../src/main.ts";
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
const SID = "S-1-5-21-1-2-3-1001";

function recorder(
  script: (file: string, args: readonly string[]) => Partial<ToolResult> = () => ({}),
) {
  const calls: string[] = [];
  const runTool: ToolRunner = async (tool, args) => {
    // Scripts and expectations name a tool without its Windows folder.
    const file = tool.replace(/^C:\\Windows\\System32\\(WindowsPowerShell\\v1\.0\\)?/, "");
    calls.push([file, ...args].join(" "));
    return { ok: true, code: "0", stdout: "", stderr: "", ...script(file, args) };
  };
  return { calls, run: runTool };
}

function manifestFile(path: string, extra: Record<string, unknown>): void {
  writeFileSync(
    path,
    JSON.stringify({ version: "0.1.0", installedAt: "2026-12-18T00:00:00Z", label: "x", ...extra }),
  );
}

describe("manifest service key", () => {
  let t: TempHome;
  beforeEach(() => {
    t = createTempHome();
  });
  afterEach(() => t.cleanup());
  const read = (extra: Record<string, unknown>) => {
    const path = join(t.root, "m.json");
    manifestFile(path, extra);
    return readManifest(path);
  };

  it("an old manifest (plistPath only) reads as launchd", () => {
    expect(read({ plistPath: "/p.plist" })?.service).toEqual({ kind: "launchd", path: "/p.plist" });
  });
  it("a service of another kind is valid without plistPath", () => {
    const m = read({ service: { kind: "systemd-user", path: "/u.service" } });
    expect(m?.service).toEqual({ kind: "systemd-user", path: "/u.service" });
    expect(m?.plistPath).toBeNull();
  });
  it("a malformed service with no plistPath is no manifest; with plistPath it falls back", () => {
    expect(read({ service: { kind: "bogus", path: "/u" } })).toBeNull();
    expect(read({ service: "x" })).toBeNull();
    expect(read({})).toBeNull();
    expect(read({ service: { kind: "bogus" }, plistPath: "/p" })?.service).toEqual({
      kind: "launchd",
      path: "/p",
    });
  });
  it("the recorded kind wins over the detected one", async () => {
    const ctx = testContext(t, 2, {
      service: { platform: "linux", release: () => "6.1", run: recorder().run },
    });
    const paths = installPaths(ctx);
    mkdirSync(paths.stateDir, { recursive: true });
    manifestFile(paths.manifest, { service: { kind: "launchd", path: paths.plist } });
    const manager = await buildService(ctx, paths, readManifest(paths.manifest));
    expect(manager.kind).toBe("launchd");
    expect((await buildService(ctx, paths, null)).kind).toBe("systemd-user");
  });
});

describe("win32 link", () => {
  let t: TempHome;
  let ctx: InstallContext;
  beforeEach(() => {
    t = createTempHome();
    ctx = testContext(t, 2, { service: { platform: "win32" } });
  });
  afterEach(() => t.cleanup());

  it("writes agent-hub.cmd with node and the launcher, % doubled, and removes only its own", () => {
    const paths = installPaths(ctx);
    expect(paths.link.endsWith("agent-hub.cmd")).toBe(true);
    expect(linkPlanLine(ctx, paths)).toBe(`Link: ${paths.link} (create)`);
    expect(makeLink(ctx, paths)).toBeNull();
    expect(readFileSync(paths.link, "utf8")).toBe(cmdContent(ctx));
    expect(cmdContent(ctx)).toContain(`"${ctx.nodePath}" "${ctx.cliBin}" %*`);
    expect(linkPlanLine(ctx, paths)).toBe(`Link: ${paths.link} (keep)`);
    expect(isOurLink(ctx, paths)).toBe(true);
    expect(cmdContent({ ...ctx, nodePath: "C:\\50%\\node.exe" })).toContain('"C:\\50%%\\node.exe"');
  });

  it("a foreign file there is a preflight problem and is never ours", () => {
    const paths = installPaths(ctx);
    mkdirSync(paths.linkDir, { recursive: true });
    writeFileSync(paths.link, "@echo hi\r\n");
    expect(linkProblemFor(ctx, paths)).toContain("not an agent-hub launcher");
    expect(isOurLink(ctx, paths)).toBe(false);
  });

  it("a profile outside ASCII is named by cmd's own variables, so the file stays ASCII", () => {
    const profile = "C:\\Users\\Ірина";
    const local = `${profile}\\AppData\\Local`;
    const under = {
      ...ctx,
      env: { ...ctx.env, USERPROFILE: profile, LocalAppData: `${local}\\` },
      nodePath: `${local}\\agent-hub\\current\\node\\node.exe`,
      // Another letter case of the same folder, and a place only the profile holds.
      cliBin: "c:\\users\\ІРИНА\\hub 50%\\agent-hub.mjs",
    };
    const text = cmdContent(under);
    expect(text).toContain(
      '"%LOCALAPPDATA%\\agent-hub\\current\\node\\node.exe" "%USERPROFILE%\\hub 50%%\\agent-hub.mjs" %*',
    );
    expect(/^[\x20-\x7e\r\n]*$/.test(text)).toBe(true);
    const paths = installPaths(under);
    expect(makeLink(under, paths)).toBeNull();
    expect(readFileSync(paths.link, "utf8")).toBe(text);
    // A folder that only starts with the profile's letters is not inside it.
    expect(makeLink({ ...under, cliBin: `${profile}2\\agent-hub.mjs` }, paths)).toContain(
      "not ASCII",
    );
  });

  it("a checkout path outside ASCII gets no file; the full command is printed", () => {
    const odd = { ...ctx, cliBin: "C:\\Проєкти\\agent-hub\\packages\\cli\\bin\\agent-hub.mjs" };
    const paths = installPaths(odd);
    const note = makeLink(odd, paths);
    expect(note).toContain(odd.cliBin);
    expect(existsSync(paths.link)).toBe(false);
    expect(linkPlanLine(odd, paths)).toContain("not ASCII");
  });
});

gated.describe("install, restart and uninstall on an injected host", { timeout: 120_000 }, () => {
  let t: TempHome;
  let offset: number;
  let core: CoreProcess | null = null;

  beforeEach(async () => {
    t = createTempHome();
    offset = await freeInstallOffset();
    writeConfig(t);
  });
  afterEach(async () => {
    if (core && core.child.exitCode === null && core.child.signalCode === null) {
      core.child.kill("SIGKILL");
      await core.exit;
    }
    core = null;
    t.cleanup();
  });

  async function cli(ctx: InstallContext, args: string[]) {
    const io = fakeIo();
    const code = await run(args, io.io, ctx);
    return { code, text: io.text() };
  }
  async function withCore(ctx: InstallContext, args: string[]) {
    core ??= startCore(t.stateDir, offset);
    await waitForMeta(BASE_API + offset, core);
    return cli(ctx, args);
  }
  const manifest = () =>
    JSON.parse(readFileSync(join(t.stateDir, "install-manifest.json"), "utf8")) as Record<
      string,
      unknown
    >;

  it("systemd-user: unit written, tools called in order, unit gone after uninstall", async () => {
    const rec = recorder();
    const ctx = testContext(t, offset, {
      service: { platform: "linux", release: () => "6.1.0", run: rec.run },
    });
    const dry = await cli(ctx, ["install", "--dry-run"]);
    expect(dry.code, dry.text).toBe(0);
    expect(dry.text).toContain("systemd user unit:");
    expect(dry.text).toContain("systemctl --user enable agent-hub-core.service");
    expect(rec.calls).toEqual(["systemctl --user show-environment"]);
    rec.calls.length = 0;

    const installed = await withCore(ctx, ["install", "--yes"]);
    expect(installed.code, installed.text).toBe(0);
    const unit = join(t.home, ".config", "systemd", "user", "agent-hub-core.service");
    expect(existsSync(unit)).toBe(true);
    expect(manifest()).toMatchObject({
      label: "agent-hub-core",
      service: { kind: "systemd-user", path: unit },
    });
    expect(manifest()).not.toHaveProperty("plistPath");
    expect(readCalls(t)).toEqual([]);
    expect(rec.calls).toEqual([
      "systemctl --user show-environment",
      "systemctl --user daemon-reload",
      "systemctl --user enable agent-hub-core.service",
      "systemctl --user restart agent-hub-core.service",
      "loginctl show-user --property=Linger",
    ]);
    rec.calls.length = 0;

    const restarted = await cli(ctx, ["restart"]);
    expect(restarted.code, restarted.text).toBe(0);
    expect(restarted.text).toContain("restarted at http://localhost:");
    // FB-112: first asked whether systemd could start it again.
    expect(rec.calls).toEqual([
      "systemctl --user show-environment",
      "systemctl --user show agent-hub-core.service --property=LoadState",
      "systemctl --user restart agent-hub-core.service",
    ]);
    rec.calls.length = 0;

    if (core) expect(await stopCore(core)).toBe(0);
    core = null;
    const removed = await cli(ctx, ["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(existsSync(unit)).toBe(false);
    expect(rec.calls).toEqual([
      "systemctl --user disable --now agent-hub-core.service",
      "systemctl --user daemon-reload",
    ]);
  });

  it("a manifest of kind systemd-user is undone as that kind, though WSL interop works now", async () => {
    const sys32 = "/mnt/c/Windows/System32";
    const rec = recorder((file, args) =>
      file === "wslpath"
        ? { stdout: args[0] === "-u" ? `${sys32}\n` : "C:\\Windows\\System32\n" }
        : {},
    );
    const ctx = testContext(t, offset, {
      service: {
        platform: "linux",
        release: () => "5.15-microsoft-standard-WSL2",
        exists: (p) => p === `${sys32}/schtasks.exe`,
        run: rec.run,
      },
    });
    const unit = join(t.home, ".config", "systemd", "user", "agent-hub-core.service");
    mkdirSync(join(unit, ".."), { recursive: true });
    writeFileSync(unit, "[Unit]\n");
    mkdirSync(t.stateDir, { recursive: true });
    writeFileSync(join(t.stateDir, "hub.db"), "");
    manifestFile(join(t.stateDir, "install-manifest.json"), {
      setups: [],
      label: "agent-hub-core",
      service: { kind: "systemd-user", path: unit },
    });
    const removed = await cli(ctx, ["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(existsSync(unit)).toBe(false);
    expect(rec.calls.some((c) => c.includes("schtasks"))).toBe(false);
    expect(rec.calls.some((c) => c.startsWith("systemctl --user disable --now"))).toBe(true);
  });

  it("win32: task file, agent-hub.cmd, tool calls in order, everything gone after uninstall", async () => {
    const rec = recorder((file) => {
      if (file === "whoami.exe") return { stdout: `"PC\\\\u","${SID}"\n` };
      if (file === "powershell.exe") return { stdout: "3\n" };
      return {};
    });
    const ctx = testContext(t, offset, {
      service: {
        platform: "win32",
        run: rec.run,
        env: { SystemRoot: "C:\\Windows", USER: "u" },
        runnerPath: "C:\\hub\\service-runner.js",
        requestShutdown: async () => "not_running",
        sleep: async () => undefined,
      },
    });
    const installed = await withCore(ctx, ["install", "--yes"]);
    expect(installed.code, installed.text).toBe(0);
    const taskFile = join(t.stateDir, "agent-hub-core.task.xml");
    expect(existsSync(taskFile)).toBe(true);
    expect(existsSync(join(t.home, ".local", "bin", "agent-hub.cmd"))).toBe(true);
    expect(manifest()).toMatchObject({
      label: `agent-hub-core-${SID}`,
      service: { kind: "task-scheduler", path: taskFile },
    });
    const label = `agent-hub-core-${SID}`;
    expect(rec.calls.filter((c) => c.startsWith("schtasks"))).toEqual([
      `schtasks.exe /End /TN ${label}`,
      `schtasks.exe /Create /TN ${label} /XML ${taskFile} /F`,
      `schtasks.exe /Run /TN ${label}`,
    ]);
    rec.calls.length = 0;
    const restarted = await cli(ctx, ["restart"]);
    expect(restarted.code, restarted.text).toBe(0);
    expect(rec.calls.filter((c) => c.startsWith("schtasks"))).toEqual([
      `schtasks.exe /End /TN ${label}`,
      `schtasks.exe /Run /TN ${label}`,
    ]);
    if (core) expect(await stopCore(core)).toBe(0);
    core = null;
    const removed = await cli(ctx, ["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(existsSync(taskFile)).toBe(false);
    expect(existsSync(join(t.home, ".local", "bin", "agent-hub.cmd"))).toBe(false);
    expect(rec.calls.some((c) => c === `schtasks.exe /Delete /TN ${label} /F`)).toBe(true);
  });

  function win32Ctx(taskState: () => string, extra: Partial<InstallContext> = {}) {
    const rec = recorder((file, args) => {
      if (file === "whoami.exe") return { stdout: `"PC\\\\u","${SID}"\n` };
      // FB-112: "none" counts only when schtasks does not find the task either.
      if (file === "schtasks.exe" && args[0] === "/Query" && taskState() === "none\n") {
        return { ok: false, code: "1" };
      }
      if (file !== "powershell.exe") return {};
      const state = taskState();
      return state === "" ? { ok: false, code: "1", stderr: "no PowerShell" } : { stdout: state };
    });
    let stopAsked = 0;
    const ctx = testContext(t, offset, {
      service: {
        platform: "win32",
        run: rec.run,
        env: { SystemRoot: "C:\\Windows", USER: "u" },
        runnerPath: "C:\\hub\\service-runner.js",
        requestShutdown: async () => {
          stopAsked += 1;
          return "not_running";
        },
        sleep: async () => undefined,
      },
      ...extra,
    });
    return { ctx, rec, stopAsked: () => stopAsked };
  }

  it("win32: restart leaves the core alone when the task is not registered", async () => {
    let state = "3\n";
    const { ctx, rec, stopAsked } = win32Ctx(() => state);
    expect((await withCore(ctx, ["install", "--yes"])).code).toBe(0);
    rec.calls.length = 0;
    const asked = stopAsked();
    state = "none\n";
    const refused = await cli(ctx, ["restart"]);
    expect(refused.code, refused.text).toBe(1);
    expect(refused.text).toContain(`task agent-hub-core-${SID}) is not registered`);
    expect(refused.text).toContain("the core was not stopped");
    expect(refused.text).toContain("Run agent-hub install");
    expect(stopAsked()).toBe(asked);
    expect(rec.calls.filter((c) => c.startsWith("schtasks"))).toEqual([
      `schtasks.exe /Query /TN agent-hub-core-${SID}`,
    ]);
    expect(core?.child.exitCode).toBeNull();
  });

  it("win32: restart goes on when the task state cannot be told", async () => {
    let state = "3\n";
    const { ctx, rec } = win32Ctx(() => state);
    expect((await withCore(ctx, ["install", "--yes"])).code).toBe(0);
    rec.calls.length = 0;
    state = "";
    await cli(ctx, ["restart"]);
    expect(rec.calls.some((c) => c.startsWith("schtasks.exe /End"))).toBe(true);
  });

  it("no answer while the task runs: both logs are named; not running: the service log", async () => {
    // What the task's state becomes after `/End` and `/Run`.
    let state = "3\n";
    let afterRun = "4\n";
    const { ctx } = win32Ctx(() => state, { metaTimeoutMs: 300 });
    const inner = ctx.service?.run as ToolRunner;
    const run: ToolRunner = async (file, args) => {
      if (args.includes("/End")) state = "3\n";
      if (args.includes("/Run")) state = afterRun;
      return inner(file, args);
    };
    const host = { ...ctx, service: { ...ctx.service, run } };
    const logs = join(t.stateDir, "logs");
    mkdirSync(logs, { recursive: true });
    for (const day of ["2026-12-21", "2026-12-22"]) {
      writeFileSync(join(logs, `core-${day}.jsonl`), "");
    }
    const serviceLog = join(logs, "service.err.log");
    const coreLog = join(logs, "core-2026-12-22.jsonl");
    const both = `Read the service log ${serviceLog} and the core log ${coreLog}.`;

    // No core is started here, so nothing ever answers.
    const installed = await cli(host, ["install", "--yes"]);
    expect(installed.code, installed.text).toBe(1);
    expect(installed.text).toContain("The service reports running");
    expect(installed.text).toContain("still starting or not answering");
    expect(installed.text).toContain(both);
    expect(installed.text).toContain("The installed files stay in place.");

    const restarted = await cli(host, ["restart"]);
    expect(restarted.code, restarted.text).toBe(1);
    expect(restarted.text).toContain(both);

    afterRun = "3\n";
    const idle = await cli(host, ["restart"]);
    expect(idle.code, idle.text).toBe(1);
    expect(idle.text).toContain(`s. Read ${serviceLog}.`);
    expect(idle.text).not.toContain("still starting");
  });

  it("the default wait for the core's first answer is 60 s", () => {
    expect(defaultInstallContext().metaTimeoutMs).toBe(60_000);
  });

  it("linux without systemctl --user: the preflight check service fails and nothing changes", async () => {
    const rec = recorder((_file, args) =>
      args[1] === "show-environment" ? { ok: false, code: "1", stderr: "no bus" } : {},
    );
    const ctx = testContext(t, offset, {
      service: { platform: "linux", release: () => "6.1.0", run: rec.run },
    });
    const before = tree(t.root);
    const result = await cli(ctx, ["install", "--yes"]);
    expect(result.code).toBe(1);
    expect(result.text).toContain('preflight check "service" failed');
    expect(result.text).toContain("no bus");
    expect(result.text).toContain("nothing changed");
    expect(tree(t.root)).toEqual(before);
  });

  it("restart without a valid manifest: exit 1, 'not installed in this home', no system call", async () => {
    const rec = recorder();
    const ctx = testContext(t, offset, { service: { platform: "linux", run: rec.run } });
    const result = await cli(ctx, ["restart"]);
    expect(result.code).toBe(1);
    expect(result.text).toContain("not installed in this home");
    expect(rec.calls).toEqual([]);
    expect(readCalls(t)).toEqual([]);
  });

  it("macOS: install, reinstall, restart and uninstall call launchctl in order", async () => {
    const ctx = testContext(t, offset);
    const uid = process.getuid?.() ?? 0;
    const target = `gui/${uid}/local.agent-hub.core`;
    const plist = installPaths(ctx).plist;
    expect((await withCore(ctx, ["install", "--yes"])).code).toBe(0);
    expect((await cli(ctx, ["install", "--yes"])).code).toBe(0);
    const restarted = await cli(ctx, ["restart"]);
    expect(restarted.code, restarted.text).toBe(0);
    if (core) expect(await stopCore(core)).toBe(0);
    core = null;
    expect((await cli(ctx, ["uninstall", "--yes"])).code).toBe(0);
    expect(readCalls(t)).toEqual([
      `bootout ${target}`,
      `bootstrap gui/${uid} ${plist}`,
      `bootout ${target}`,
      `bootstrap gui/${uid} ${plist}`,
      `kickstart -k ${target}`,
      `bootout ${target}`,
    ]);
  });

  it("remote set-origin prints agent-hub restart, then the launchctl kickstart line", async () => {
    const ctx = testContext(t, offset);
    const result = await cli(ctx, ["remote", "set-origin", "https://desk.tail-net.ts.net:47843"]);
    expect(result.code, result.text).toBe(0);
    const uid = process.getuid?.() ?? 0;
    expect(result.text).toContain(
      `  agent-hub restart\n  launchctl kickstart -k gui/${uid}/local.agent-hub.core`,
    );
  });

  it("wsl-task: install, restart and uninstall run through the Windows tools of the distro", async () => {
    const sys32 = "/mnt/c/Windows/System32";
    const label = `agent-hub-core-wsl-Ubuntu-${SID}`;
    const rec = recorder((file, args) => {
      if (file === "wslpath") {
        if (args[0] === "-u") return { stdout: `${sys32}\n` };
        return {
          stdout:
            args[1] === sys32 ? "C:\\Windows\\System32\n" : `\\\\wsl.localhost\\Ubuntu${args[1]}\n`,
        };
      }
      if (file.endsWith("whoami.exe")) return { stdout: `"PC\\\\u","${SID}"\n` };
      if (file.endsWith("powershell.exe")) return { stdout: "3\n" };
      return {};
    });
    const ctx = testContext(t, offset, {
      service: {
        platform: "linux",
        release: () => "5.15-microsoft-standard-WSL2",
        exists: (p) => p === `${sys32}/schtasks.exe`,
        run: rec.run,
        env: { USER: "u", WSL_DISTRO_NAME: "Ubuntu" },
        runnerPath: "/hub/service-runner.js",
        requestShutdown: async () => "not_running",
        sleep: async () => undefined,
      },
    });
    const installed = await withCore(ctx, ["install", "--yes"]);
    expect(installed.code, installed.text).toBe(0);
    const taskFile = join(t.stateDir, "agent-hub-core.task.xml");
    expect(existsSync(taskFile)).toBe(true);
    expect(manifest()).toMatchObject({ label, service: { kind: "wsl-task", path: taskFile } });
    const schtasks = () => rec.calls.filter((c) => c.startsWith(`${sys32}/schtasks.exe`));
    expect(schtasks().map((c) => c.split(" ").slice(1, 4).join(" "))).toEqual([
      `/End /TN ${label}`,
      `/Create /TN ${label}`,
      `/Run /TN ${label}`,
    ]);
    rec.calls.length = 0;
    expect((await cli(ctx, ["restart"])).code).toBe(0);
    expect(schtasks().map((c) => c.split(" ").slice(1, 4).join(" "))).toEqual([
      `/End /TN ${label}`,
      `/Run /TN ${label}`,
    ]);
    if (core) expect(await stopCore(core)).toBe(0);
    core = null;
    const removed = await cli(ctx, ["uninstall", "--yes"]);
    expect(removed.code, removed.text).toBe(0);
    expect(existsSync(taskFile)).toBe(false);
    expect(rec.calls).toContain(`${sys32}/schtasks.exe /Delete /TN ${label} /F`);
  });

  it("FB-112: restart leaves the core alone when systemd does not answer", async () => {
    let broken = false;
    const rec = recorder(() =>
      broken ? { ok: false, code: "1", stderr: "Failed to connect to bus" } : undefined,
    );
    const service = { platform: "linux", release: () => "6.1.0", run: rec.run };
    const ctx = testContext(t, offset, { service });
    expect((await withCore(ctx, ["install", "--yes"])).code).toBe(0);
    rec.calls.length = 0;
    broken = true;
    const refused = await cli(ctx, ["restart"]);
    expect(refused.code, refused.text).toBe(1);
    expect(refused.text).toContain("the core was not stopped");
    expect(rec.calls).toEqual(["systemctl --user show-environment"]);
    expect(core?.child.exitCode).toBeNull();
  });

  it("restart waits on the port the service was installed with, not this shell's offset", async () => {
    const rec = recorder();
    const service = { platform: "linux", release: () => "6.1.0", run: rec.run };
    const ctx = testContext(t, offset, { service });
    expect((await withCore(ctx, ["install", "--yes"])).code).toBe(0);
    expect(manifest()).toMatchObject({ service: { portOffset: offset } });
    const { AGENT_HUB_PORT_OFFSET: _drop, ...env } = ctx.env;
    const bare = { ...ctx, env };
    const restarted = await cli(bare, ["restart"]);
    expect(restarted.code, restarted.text).toBe(0);
    expect(restarted.text).toContain(`http://localhost:${BASE_API + offset}`);
  });

  it("macOS: a plugin's servicePathBin that throws fails at LaunchAgent", async () => {
    const ctx = testContext(t, offset);
    const setupLoader: SetupLoader = async () => {
      const claude = (await defaultLoader("@agent-hub/provider-claude")) as {
        default: ProviderSetup;
      };
      return {
        default: {
          ...claude.default,
          servicePathBin: () => {
            throw new Error("no bin");
          },
        },
      };
    };
    core = startCore(t.stateDir, offset);
    await waitForMeta(BASE_API + offset, core);
    const result = await cli({ ...ctx, setupLoader }, ["install", "--yes"]);
    expect(result.code).toBe(1);
    expect(result.text).toContain("failed at LaunchAgent: no bin");
  });
});
