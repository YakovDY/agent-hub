import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectServiceKind, type ShutdownAnswer, serviceManager } from "./service.ts";
import { buildTaskXml, quoteArg, taskAction, taskBytes } from "./service-task.ts";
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

it("starts the Windows tools by their full path", async () => {
  const files: string[] = [];
  const rec = native();
  await serviceManager(
    "task-scheduler",
    depsOf(tempDir(), {
      platform: "win32",
      env: { SystemRoot: "C:\\Windows", USER: "u" },
      runnerPath: "C:\\hub\\service-runner.js",
      run: (file, args) => {
        files.push(file);
        return rec.run(file, args);
      },
    }),
  );
  expect(files).toContain("C:\\Windows\\System32\\whoami.exe");
  for (const file of files) expect(file).toMatch(/^C:\\Windows\\System32\\/);
});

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
    expect(await manager.install(specOf(dir), () => undefined)).toMatchObject({
      ok: false,
      action: "schtasks /Create",
      code: "1",
      stderr: "Access is denied.",
    });
    const result = await manager.install(specOf(dir), () => undefined);
    expect(result.ok === false && result.hint).toContain(
      `schtasks /Delete /TN ${manager.label} /F`,
    );
    expect(rec.calls.some((c) => c.includes("/Run"))).toBe(false);
  });

  it("an old task that refuses /Create is removed and made again", async () => {
    const dir = tempDir();
    let creates = 0;
    const rec = native((_f, args) =>
      args[0] === "/Create" && ++creates === 1
        ? failure("1", "ERROR: Access is denied.")
        : undefined,
    );
    const manager = await serviceManager("task-scheduler", winDeps(dir, rec));
    mkdirSync(`${dir}/.agent-hub`, { recursive: true });
    expect((await manager.install(specOf(dir), () => undefined)).ok).toBe(true);
    const tasks = rec.calls.filter((c) => /\/(Create|Delete|Run) /.test(c));
    expect(tasks).toEqual([
      `schtasks.exe /Create /TN ${manager.label} /XML ${manager.path} /F`,
      `schtasks.exe /Delete /TN ${manager.label} /F`,
      `schtasks.exe /Create /TN ${manager.label} /XML ${manager.path} /F`,
      `schtasks.exe /Run /TN ${manager.label}`,
    ]);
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

describe("task state, stop and uninstall edge cases", () => {
  const winDeps = (rec: ReturnType<typeof native>, extra = {}) =>
    depsOf(tempDir(), {
      platform: "win32",
      run: rec.run,
      env: { SystemRoot: "C:\\Windows", USER: "u" },
      requestShutdown: async () => "not_running",
      idleWaitMs: 30,
      ...extra,
    });

  it("status: none is not loaded; an unreadable state is not loaded and running unknown", async () => {
    const none = await serviceManager(
      "task-scheduler",
      winDeps(native((f) => (f === "powershell.exe" ? { stdout: "none\r\n" } : undefined))),
    );
    expect(await none.status()).toEqual({ loaded: false, running: false });
    const broken = await serviceManager(
      "task-scheduler",
      winDeps(native((f) => (f === "powershell.exe" ? failure("1", "x") : undefined))),
    );
    expect(await broken.status()).toEqual({ loaded: false, running: null });
  });

  it("stop fails when the task never goes idle", async () => {
    const manager = await serviceManager(
      "task-scheduler",
      winDeps(native((f) => (f === "powershell.exe" ? { stdout: "4\n" } : undefined))),
    );
    const result = await manager.stop();
    expect(result).toMatchObject({ ok: false, stderr: "the task did not end" });
  });

  it("an unreadable state sleeps one second and goes on", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const rec = native((f) => {
      if (f !== "powershell.exe") return undefined;
      calls += 1;
      return calls === 1 ? failure("1", "x") : { stdout: "3\n" };
    });
    const manager = await serviceManager(
      "task-scheduler",
      winDeps(rec, { sleep: async (ms: number) => void sleeps.push(ms) }),
    );
    expect(await manager.stop()).toEqual({ ok: true });
    expect(sleeps).toEqual([1000]);
  });

  it("a failed /Delete throws unless the task is known to be gone", async () => {
    const del = (state: string | null) =>
      native((f, args) => {
        if (args[0] === "/Delete") return failure("1", "denied");
        if (f === "powershell.exe") return state === null ? failure("1", "x") : { stdout: state };
        return undefined;
      });
    const unknown = await serviceManager("task-scheduler", winDeps(del(null)));
    await expect(unknown.uninstall(() => undefined)).rejects.toThrow(/Delete failed/);
    const gone = await serviceManager("task-scheduler", winDeps(del("none")));
    expect(await gone.uninstall(() => undefined)).toEqual([]);
    const present = await serviceManager("task-scheduler", winDeps(del("3")));
    await expect(present.uninstall(() => undefined)).rejects.toThrow(/Delete failed/);
  });

  it("wsl-task without callable Windows programs: the XML goes, the note names the Windows command", async () => {
    const dir = tempDir();
    const rec = recorder((file, args) => {
      if (file === "wslpath") return failure("1", "no");
      if (file.endsWith("whoami.exe")) return WHOAMI;
      if (args[0] === "/Delete") return failure("1", "no");
      if (file.endsWith("powershell.exe")) return failure("1", "no");
      return undefined;
    });
    const manager = await serviceManager("wsl-task", {
      ...depsOf(dir),
      platform: "linux",
      run: rec.run,
      release: () => "5.15-microsoft",
      exists: () => false,
      env: { USER: "u", WSL_DISTRO_NAME: "Ubuntu" },
      requestShutdown: async () => "not_running",
      idleWaitMs: 10,
    });
    mkdirSync(`${dir}/.agent-hub`, { recursive: true });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(manager.path, "x");
    const notes = await manager.uninstall(() => undefined);
    expect(existsSync(manager.path)).toBe(false);
    expect(notes.join("\n")).toContain(`schtasks /Delete /TN ${manager.label} /F`);
    const problem = await manager.problem();
    expect(problem).toContain("[interop]");
    expect(problem).toContain("enabled=true");
    expect(problem).toContain("wsl --shutdown");
    expect(problem).toContain("agent-hub uninstall");
    expect(problem).toContain("[boot] systemd=true");
  });
});

describe("taskAction", () => {
  const spec = specOf("/tmp/x");
  const base = {
    spec,
    taskFile: "C:\\s\\t.xml",
    runner: "C:\\r\\runner.js",
    systemRoot: "C:\\Windows",
  };
  it("runs the core through conhost, or through wsl.exe for the WSL task", () => {
    const native = taskAction({ ...base, wsl: null });
    expect(native.command).toBe("C:\\Windows\\System32\\conhost.exe");
    expect(native.args).toMatch(/^--headless .*runner\.js/);
    const wsl = taskAction({
      ...base,
      wsl: { sys32Win: "C:\\Windows\\System32", distro: "Ubuntu 24", user: "me" },
    });
    expect(wsl.args).toContain('wsl.exe" -d "Ubuntu 24" -u me --exec');
  });
});

describe("startProblem (FB-112)", () => {
  const RECORDED = { recordedLabel: "agent-hub-core-wsl-Ubuntu", recordedPath: "/x/task.xml" };
  const unexecutable = failure("ENOEXEC", "spawn ENOEXEC");

  async function wsl(script: Script, extra: Partial<Parameters<typeof depsOf>[1]> = {}) {
    const rec = recorder((file, args) => {
      const name = file.split("/").at(-1) ?? file;
      if (file === "wslpath") {
        return {
          stdout: args[0] === "-u" ? "/mnt/c/Windows/System32\n" : "C:\\Windows\\System32\n",
        };
      }
      return script(name, args);
    });
    const manager = await serviceManager(
      "wsl-task",
      depsOf(tempDir(), {
        platform: "linux",
        env: { USER: "u", WSL_DISTRO_NAME: "Ubuntu" },
        release: () => "6.6-microsoft-standard-WSL2",
        exists: () => true,
        run: rec.run,
        ...RECORDED,
        ...extra,
      }),
    );
    return { problem: await manager.startProblem(), calls: rec.calls };
  }
  const psCalls = (calls: string[]) => calls.filter((call) => call.includes("powershell.exe"));

  it("a registered task: nothing holds back", async () => {
    const found = await wsl((name) =>
      name === "powershell.exe" ? { stdout: "4\r\n" } : undefined,
    );
    expect(found.problem).toBeNull();
  });

  it("no Windows folder at all: windows", async () => {
    const found = await wsl(() => undefined, { exists: () => false });
    expect(found.problem?.kind).toBe("windows");
    expect(found.problem?.fix).toContain("wsl --shutdown");
  });

  it("a task that is certainly not there: unregistered", async () => {
    const found = await wsl((name) =>
      name === "powershell.exe" ? { stdout: "none\r\n" } : undefined,
    );
    expect(found.problem).toMatchObject({ kind: "unregistered" });
  });

  it("neither PowerShell nor schtasks can be executed: windows, after a second try", async () => {
    for (const result of [unexecutable, failure("1", "<3>WSL (12) ERROR: UtilConnectUnix: 111")]) {
      const found = await wsl((name) =>
        name === "powershell.exe" || name === "schtasks.exe" ? result : undefined,
      );
      expect(found.problem?.kind).toBe("windows");
      expect(psCalls(found.calls)).toHaveLength(2);
    }
  });

  it("anything less certain goes on: a time limit, an exit code, schtasks that answers", async () => {
    const timeout = { ...failure("error", ""), timedOut: true };
    const cases: Script[] = [
      (name) => (name.endsWith(".exe") ? timeout : undefined),
      (name) => (name.endsWith(".exe") ? failure("1", "denied") : undefined),
      (name) => (name === "powershell.exe" ? unexecutable : undefined),
      (name) =>
        name === "powershell.exe" ? timeout : name === "schtasks.exe" ? unexecutable : undefined,
    ];
    for (const script of cases) expect((await wsl(script)).problem).toBeNull();
  });

  it("native Windows: only a certain 'no task' holds back", async () => {
    const ask = async (
      stdout: Partial<ReturnType<typeof failure>>,
      script: Script = () => undefined,
    ) => {
      const rec = native((file, args) => (file === "powershell.exe" ? stdout : script(file, args)));
      const manager = await serviceManager(
        "task-scheduler",
        depsOf(tempDir(), { platform: "win32", runnerPath: "C:\\hub\\r.js", run: rec.run }),
      );
      return manager.startProblem();
    };
    expect((await ask({ stdout: "none\r\n" }))?.kind).toBe("unregistered");
    expect(await ask(unexecutable)).toBeNull();
    // No SID and no recorded label: the name asked for may be wrong.
    expect(
      await ask({ stdout: "none\r\n" }, (file) => (file === "whoami.exe" ? failure() : undefined)),
    ).toBeNull();
  });
});
