import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectServiceKind, type ShutdownAnswer, serviceManager } from "./service.ts";
import { buildTaskXml, quoteArg, taskBytes } from "./service-task.ts";
import { depsOf, failure, recorder, type Script, specOf, tempDir } from "./service-test-support.ts";

const SID = "S-1-5-21-1111-2222-3333-1001";
const WHOAMI = { stdout: `"PC\\\\user","${SID}"\r\n` };

function native(script: Script = () => undefined) {
  return recorder((file, args) => {
    const scripted = script(file, args);
    if (scripted) return scripted;
    if (file === "whoami.exe") return WHOAMI;
    if (file === "powershell.exe") return { stdout: "3\r\n" };
    return undefined;
  });
}

describe("quoteArg", () => {
  it("follows the MSVC rules", () => {
    expect(quoteArg("plain")).toBe("plain");
    expect(quoteArg("a b")).toBe('"a b"');
    expect(quoteArg("C:\\x\\", true)).toBe('"C:\\x\\\\"');
    expect(quoteArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(quoteArg('a\\"b')).toBe('"a\\\\\\"b"');
    expect(quoteArg("")).toBe('""');
  });
});

describe("task definition", () => {
  const xml = buildTaskXml({
    sid: SID,
    command: "C:\\W\\conhost.exe",
    args: 'a "b" <c>&',
    description: "d",
  });
  it("carries the user's SID in the trigger and the principal, and the documented settings", () => {
    expect(xml.match(new RegExp(`<UserId>${SID}</UserId>`, "g"))).toHaveLength(2);
    for (const part of [
      "<LogonTrigger>",
      "<LogonType>InteractiveToken</LogonType>",
      "<RunLevel>LeastPrivilege</RunLevel>",
      "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
      "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
      "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
      "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
      "<AllowStartOnDemand>true</AllowStartOnDemand>",
      "<StartWhenAvailable>true</StartWhenAvailable>",
      "<Priority>5</Priority>",
      "<Interval>PT1M</Interval>",
      "<Count>10</Count>",
      "<Hidden>false</Hidden>",
      "<Arguments>a &quot;b&quot; &lt;c&gt;&amp;</Arguments>",
    ]) {
      expect(xml).toContain(part);
    }
  });
  it("is written as UTF-16LE with a BOM", () => {
    const bytes = taskBytes(xml);
    expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    expect(bytes.subarray(2).toString("utf16le")).toBe(xml);
  });
});

describe("native Task Scheduler", () => {
  const winDeps = (
    dir: string,
    rec: ReturnType<typeof native>,
    answers: ShutdownAnswer[] = ["not_running"],
  ) =>
    depsOf(dir, {
      platform: "win32",
      run: rec.run,
      env: { SystemRoot: "C:\\Windows", USER: "u" },
      runnerPath: "C:\\hub\\packages\\platform\\dist\\service-runner.js",
      requestShutdown: async () => answers.shift() ?? "not_running",
    });

  it("installs: file, stop, /Create, /Run; uninstall: stop, /Delete, file gone", async () => {
    const dir = tempDir();
    const rec = native();
    const manager = await serviceManager("task-scheduler", winDeps(dir, rec));
    expect(manager.label).toBe(`agent-hub-core-${SID}`);
    expect(manager.path).toBe(`${dir}/.agent-hub/agent-hub-core.task.xml`);
    const steps: string[] = [];
    const spec = specOf(dir, {
      nodePath: "C:\\Program Files\\nodejs\\node.exe",
      pathBin: "C:\\bin\\claude.exe",
      portOffset: 3,
    });
    mkdirSync(spec.stateDir, { recursive: true });
    expect(await manager.install(spec, (s) => steps.push(s))).toEqual({ ok: true });
    expect(steps).toEqual(["task file", "schtasks"]);
    expect(statSync(manager.path).mode & 0o777).toBe(0o600);
    const bytes = readFileSync(manager.path);
    expect([...bytes.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    const text = bytes.subarray(2).toString("utf16le");
    expect(text).toContain("<Command>C:\\Windows\\System32\\conhost.exe</Command>");
    expect(text).toContain("--headless &quot;C:\\Program Files\\nodejs\\node.exe&quot;");
    expect(text).toContain("--offset 3");
    expect(text).toContain("--path-bin C:\\bin\\claude.exe");
    expect(rec.calls.filter((c) => c.startsWith("schtasks"))).toEqual([
      `schtasks.exe /End /TN ${manager.label}`,
      `schtasks.exe /Create /TN ${manager.label} /XML ${manager.path} /F`,
      `schtasks.exe /Run /TN ${manager.label}`,
    ]);
    rec.calls.length = 0;
    await manager.uninstall((s) => steps.push(s));
    expect(rec.calls.filter((c) => c.startsWith("schtasks"))).toEqual([
      `schtasks.exe /End /TN ${manager.label}`,
      `schtasks.exe /Delete /TN ${manager.label} /F`,
    ]);
    expect(existsSync(manager.path)).toBe(false);
  });

  it("a refused /Create is reported with the code and text", async () => {
    const dir = tempDir();
    const rec = native((_f, args) =>
      args[0] === "/Create" ? failure("1", "Access is denied.") : undefined,
    );
    const manager = await serviceManager("task-scheduler", winDeps(dir, rec));
    mkdirSync(`${dir}/.agent-hub`, { recursive: true });
    expect(await manager.install(specOf(dir), () => undefined)).toEqual({
      ok: false,
      action: "schtasks /Create",
      code: "1",
      stderr: "Access is denied.",
    });
    expect(rec.calls.some((c) => c.includes("/Run"))).toBe(false);
  });

  it("stop: shutdown answered, then /End and wait until idle", async () => {
    let state = 4;
    const rec = native((file) =>
      file === "powershell.exe" ? { stdout: `${state--}\n` } : undefined,
    );
    const manager = await serviceManager("task-scheduler", winDeps(tempDir(), rec, ["stopped"]));
    expect(await manager.stop()).toEqual({ ok: true });
    expect(rec.calls.filter((c) => c.startsWith("powershell.exe")).length).toBeGreaterThanOrEqual(
      2,
    );
    expect(rec.calls.filter((c) => c.includes("/End"))).toHaveLength(1);
  });

  it("stop: failure -> /End, ask again: gone is ok, else stop failed", async () => {
    const asked: string[] = [];
    const answers: ShutdownAnswer[] = ["timeout", "stopped"];
    const b = await serviceManager("task-scheduler", {
      ...winDeps(tempDir(), native()),
      requestShutdown: async () => {
        const answer = answers.shift() ?? "timeout";
        asked.push(answer);
        return answer;
      },
    });
    expect(await b.stop()).toEqual({ ok: true });
    expect(asked).toEqual(["timeout", "stopped"]);
    const c = await serviceManager(
      "task-scheduler",
      winDeps(tempDir(), native(), ["timeout", "timeout"]),
    );
    expect((await c.stop()).ok).toBe(false);
  });

  it("uninstall fails at step service when the core cannot be stopped, deleting nothing", async () => {
    const rec = native();
    const manager = await serviceManager(
      "task-scheduler",
      winDeps(tempDir(), rec, ["timeout", "timeout"]),
    );
    const steps: string[] = [];
    await expect(manager.uninstall((s) => steps.push(s))).rejects.toThrow(/stop the core/);
    expect(steps).toEqual(["service"]);
    expect(rec.calls.some((c) => c.includes("/Delete"))).toBe(false);
  });

  it("refuses control characters, %name% and $( in a path", async () => {
    const manager = await serviceManager("task-scheduler", winDeps(tempDir(), native()));
    expect(await manager.problem(specOf("/x"))).toBeNull();
    expect(await manager.problem(specOf("/x", { coreMain: "C:\\a\nb" }))).toContain(
      "control character",
    );
    expect(await manager.problem(specOf("/x", { coreMain: "C:\\%APPDATA%\\x" }))).toContain(
      "%name%",
    );
    expect(await manager.problem(specOf("/x", { coreMain: "C:\\a$(b)" }))).toContain("$(");
    expect(await manager.problem(specOf("/x", { coreMain: "C:\\50% off\\x" }))).toBeNull();
  });

  it("detects win32 as a task and reads the running state from [int]State", async () => {
    expect(await detectServiceKind({ ...depsOf("/h"), platform: "win32" })).toBe("task-scheduler");
    const rec = native((file) => (file === "powershell.exe" ? { stdout: "4\r\n" } : undefined));
    const manager = await serviceManager("task-scheduler", winDeps(tempDir(), rec));
    expect(await manager.status()).toEqual({ loaded: true, running: true });
  });
});

describe("WSL logon task", () => {
  const SYS = "/mnt/c/Windows/System32";
  function wslRec(extra: Script = () => undefined) {
    return recorder((file, args) => {
      if (file === "wslpath") {
        if (args[0] === "-u") return { stdout: `${SYS}\n` };
        if (args[1] === SYS) return { stdout: "C:\\Windows\\System32\n" };
        return { stdout: `\\\\wsl.localhost\\Ubuntu${String(args[1]).replaceAll("/", "\\")}\n` };
      }
      if (file.endsWith("whoami.exe")) return WHOAMI;
      if (file.endsWith("powershell.exe")) return { stdout: "3" };
      return extra(file, args);
    });
  }
  const wslDeps = (dir: string, rec: ReturnType<typeof wslRec>, interop = true) =>
    depsOf(dir, {
      platform: "linux",
      run: rec.run,
      release: () => "5.15.0-microsoft-standard-WSL2",
      exists: (p) => interop && p === `${SYS}/schtasks.exe`,
      env: { USER: "u", WSL_DISTRO_NAME: "Ubuntu-22.04" },
      runnerPath: "/hub/packages/platform/dist/service-runner.js",
      requestShutdown: async () => "not_running",
    });

  it("is detected when Windows programs are callable, whatever systemd does", async () => {
    const rec = wslRec();
    expect(await detectServiceKind(wslDeps(tempDir(), rec))).toBe("wsl-task");
    expect(await detectServiceKind(wslDeps(tempDir(), rec, false))).toBe("systemd-user");
    expect(
      await detectServiceKind({ ...depsOf("/h"), platform: "linux", release: () => "6.1.0" }),
    ).toBe("systemd-user");
  });

  it("runs the core inside the distro with wsl.exe --exec and creates the task from a Windows path", async () => {
    const dir = tempDir();
    const rec = wslRec();
    const manager = await serviceManager("wsl-task", wslDeps(dir, rec));
    expect(manager.label).toBe(`agent-hub-core-wsl-Ubuntu-22.04-${SID}`);
    mkdirSync(`${dir}/.agent-hub`, { recursive: true });
    expect(await manager.install(specOf(dir), () => undefined)).toEqual({ ok: true });
    const text = readFileSync(manager.path).subarray(2).toString("utf16le");
    expect(text).toContain("<Command>C:\\Windows\\System32\\conhost.exe</Command>");
    expect(text).toContain(
      "--headless &quot;C:\\Windows\\System32\\wsl.exe&quot; -d Ubuntu-22.04 -u u --exec",
    );
    const create = rec.calls.find((c) => c.includes("/Create")) as string;
    expect(
      create.startsWith(
        `${SYS}/schtasks.exe /Create /TN ${manager.label} /XML \\\\wsl.localhost\\Ubuntu`,
      ),
    ).toBe(true);
    expect(rec.calls).toContain(`${SYS}/schtasks.exe /Run /TN ${manager.label}`);
  });

  it("a refused /Create names the exact command to retry", async () => {
    const dir = tempDir();
    const rec = wslRec((file, args) =>
      file.endsWith("schtasks.exe") && args[0] === "/Create" ? failure("1", "denied") : undefined,
    );
    const manager = await serviceManager("wsl-task", wslDeps(dir, rec));
    mkdirSync(`${dir}/.agent-hub`, { recursive: true });
    const result = await manager.install(specOf(dir), () => undefined);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.hint).toContain(`/Create /TN ${manager.label} /XML`);
  });
});
