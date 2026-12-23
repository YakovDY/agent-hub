/**
 * Windows Task Scheduler logon task, native (`task-scheduler`) or running the core inside a WSL
 * distro (`wsl-task`). Per user, no admin rights: the trigger and the principal carry the user's
 * SID (a trigger with no `UserId` means any user, which needs admin). A task has no environment
 * block and no log files, so it runs `service-runner.js`, which sets them and restarts the core.
 */

import { mkdirSync, rmSync } from "node:fs";
import { dirname, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { fileGuard } from "./fs.ts";
import { detectLayout, stablePath } from "./layout.ts";
import { system32 } from "./os.ts";
import {
  escapeXml,
  hasControlChar,
  type ResolvedDeps,
  type ServiceKind,
  type ServiceManager,
  type ServiceResult,
  type ServiceSpec,
  type StartProblem,
  type ToolResult,
} from "./service.ts";

export const TASK_FILE = "agent-hub-core.task.xml";

/** FB-112: what a WSL distro that lost Windows says; `agent-hub doctor` shows the same words. */
export const WINDOWS_NOT_CALLABLE: StartProblem = {
  kind: "windows",
  why: "Windows programs cannot be called from this distro",
  fix:
    'In PowerShell run "wsl --shutdown", then open the distro again and run agent-hub restart ' +
    "(or log on to Windows again); /etc/wsl.conf needs [interop] enabled=true and [automount] " +
    "enabled=true.",
};

/** The program ran and answered with an exit code of failure; no spawn error, no time limit. */
function exitedWithFailure(result: ToolResult): boolean {
  return !result.ok && !result.timedOut && /^\d+$/.test(result.code);
}

/** Task Scheduler's state of a disabled task. */
const DISABLED_STATE = 1;

/** True in a WSL distro (the kernel release names `microsoft`). */
export function isWsl(deps: ResolvedDeps): boolean {
  try {
    return /microsoft/i.test(deps.release());
  } catch {
    return false;
  }
}

export interface WslTools {
  /** `/mnt/c/Windows/System32` */
  sys32: string;
  /** `C:\Windows\System32` */
  sys32Win: string;
}

/** Where the Windows programs are, or null when WSL interop is off. */
export async function wslTools(deps: ResolvedDeps): Promise<WslTools | null> {
  const unix = await deps.run("wslpath", ["-u", "C:\\Windows\\System32"]);
  const sys32 = unix.stdout.trim();
  if (!unix.ok || sys32 === "" || !deps.exists(posix.join(sys32, "schtasks.exe"))) return null;
  const win = await deps.run("wslpath", ["-w", sys32]);
  const sys32Win = win.stdout.trim();
  return win.ok && sys32Win !== "" ? { sys32, sys32Win } : null;
}

/** MSVC command-line quoting; `force` quotes a word that needs none (paths). */
export function quoteArg(value: string, force = false): string {
  if (!force && value !== "" && !/[\s"]/.test(value)) return value;
  let out = '"';
  let slashes = 0;
  for (const ch of value) {
    if (ch === "\\") slashes += 1;
    else if (ch === '"') {
      out += `${"\\".repeat(slashes * 2 + 1)}"`;
      slashes = 0;
    } else {
      out += "\\".repeat(slashes) + ch;
      slashes = 0;
    }
  }
  return `${out}${"\\".repeat(slashes * 2)}"`;
}

const isWindowsPath = (path: string): boolean => /^[A-Za-z]:|^\\\\/.test(path);
const joinLike = (base: string, name: string): string =>
  isWindowsPath(base) ? win32.join(base, name) : posix.join(base, name);

export interface TaskXmlInput {
  sid: string;
  command: string;
  args: string;
  description: string;
}

/** The task definition; written as UTF-16LE with a BOM (`taskBytes`). */
export function buildTaskXml(input: TaskXmlInput): string {
  const sid = escapeXml(input.sid);
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo>",
    `    <Description>${escapeXml(input.description)}</Description>`,
    "  </RegistrationInfo>",
    "  <Triggers>",
    "    <LogonTrigger>",
    "      <Enabled>true</Enabled>",
    `      <UserId>${sid}</UserId>`,
    "    </LogonTrigger>",
    "  </Triggers>",
    "  <Principals>",
    '    <Principal id="Author">',
    `      <UserId>${sid}</UserId>`,
    "      <LogonType>InteractiveToken</LogonType>",
    "      <RunLevel>LeastPrivilege</RunLevel>",
    "    </Principal>",
    "  </Principals>",
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "    <AllowHardTerminate>true</AllowHardTerminate>",
    "    <StartWhenAvailable>true</StartWhenAvailable>",
    "    <AllowStartOnDemand>true</AllowStartOnDemand>",
    "    <Enabled>true</Enabled>",
    "    <Hidden>false</Hidden>",
    "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "    <Priority>5</Priority>",
    "    <RestartOnFailure>",
    "      <Interval>PT1M</Interval>",
    "      <Count>10</Count>",
    "    </RestartOnFailure>",
    "  </Settings>",
    '  <Actions Context="Author">',
    "    <Exec>",
    `      <Command>${escapeXml(input.command)}</Command>`,
    `      <Arguments>${escapeXml(input.args)}</Arguments>`,
    "    </Exec>",
    "  </Actions>",
    "</Task>",
    "",
  ].join("\r\n");
}

export function taskBytes(xml: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le")]);
}

const runnerDefault = (): string => {
  const self = import.meta.url;
  const runner = fileURLToPath(
    new URL(`./service-runner${self.endsWith(".ts") ? ".ts" : ".js"}`, self),
  );
  // In a bundle the definition names `current`, not the version folder (FB-98 D1).
  return stablePath(detectLayout(self), runner);
};

/** The runner's command line after `node <runner>`. */
export function runnerArgs(spec: ServiceSpec, taskFile: string): string[] {
  return [
    "--home",
    spec.stateDir,
    "--offset",
    String(spec.portOffset),
    ...(spec.pathBin === null ? [] : ["--path-bin", spec.pathBin]),
    "--out",
    spec.outLog,
    "--err",
    spec.errLog,
    "--while",
    taskFile,
    "--",
    spec.nodePath,
    spec.coreMain,
  ];
}

export interface TaskActionInput {
  spec: ServiceSpec;
  taskFile: string;
  /** The service runner script the task starts. */
  runner: string;
  systemRoot: string;
  /** Set for the WSL task: the Windows System32 folder, the distro and the Linux user. */
  wsl: { sys32Win: string; distro: string; user: string } | null;
}

/** The command and arguments of the task's one action, native or through `wsl.exe`. */
export function taskAction(input: TaskActionInput): { command: string; args: string } {
  const { spec, taskFile, runner, wsl } = input;
  const inner = [spec.nodePath, runner].map((word) => quoteArg(word, true));
  const rest = runnerArgs(spec, taskFile).map((word) => quoteArg(word));
  if (wsl === null) {
    return {
      command: win32.join(input.systemRoot, "System32", "conhost.exe"),
      args: ["--headless", ...inner, ...rest].join(" "),
    };
  }
  const sys = wsl.sys32Win;
  return {
    command: `${sys}\\conhost.exe`,
    args: [
      "--headless",
      quoteArg(`${sys}\\wsl.exe`, true),
      "-d",
      quoteArg(wsl.distro),
      ...(wsl.user === "" ? [] : ["-u", quoteArg(wsl.user)]),
      "--exec",
      ...inner,
      ...rest,
    ].join(" "),
  };
}

/** Why the spec cannot go into a task definition, or null. */
export function taskSpecProblem(spec: ServiceSpec): string | null {
  for (const [key, value] of Object.entries(spec)) {
    if (typeof value !== "string") continue;
    if (hasControlChar(value)) return `${key} holds a control character`;
    if (/%[^%]+%/.test(value)) return `${key} holds a %name% that the Task Scheduler would expand`;
    if (value.includes("$(")) return `${key} holds "$("`;
  }
  return null;
}

const sanitize = (text: string): string => text.replaceAll(/[^A-Za-z0-9._-]/g, "_");
const IDLE_POLL_MS = 250;

export async function taskManager(
  kind: Extract<ServiceKind, "task-scheduler" | "wsl-task">,
  deps: ResolvedDeps,
): Promise<ServiceManager> {
  const wsl = kind === "wsl-task";
  // FB-112: a failed or slow `wslpath` gets a second chance before the fallback folder is used.
  const tools = wsl ? ((await wslTools(deps)) ?? (await wslTools(deps))) : null;
  const sys32 = tools?.sys32 ?? null;
  const exe = (name: string): string => {
    if (wsl) return posix.join(sys32 ?? "/mnt/c/Windows/System32", `${name}.exe`);
    return system32(`${name}.exe`, deps.env);
  };
  const schtasks = exe("schtasks");
  const powershell = wsl
    ? posix.join(sys32 ?? "/mnt/c/Windows/System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : system32("powershell.exe", deps.env);
  const distro = wsl
    ? (deps.env.WSL_DISTRO_NAME ??
      /^\\\\wsl[.$a-z]*\\([^\\]+)/i.exec(
        (await deps.run("wslpath", ["-w", "/"])).stdout.trim(),
      )?.[1] ??
      "")
    : "";
  const user = deps.env.USER ?? deps.env.LOGNAME ?? "";

  // The user's SID, from ASCII output (no code-page trouble).
  const whoami = await deps.run(exe("whoami"), ["/user", "/fo", "csv", "/nh"]);
  const sid = /S-1-[\d-]+/.exec(whoami.stdout)?.[0] ?? "";
  const label =
    deps.recordedLabel ??
    (wsl ? `agent-hub-core-wsl-${sanitize(distro)}-${sid}` : `agent-hub-core-${sid}`);
  const path = deps.recordedPath ?? joinLike(deps.stateDir, TASK_FILE);
  const write = deps.writeFile ?? ((p, bytes, mode) => fileGuard.writeAtomic(p, bytes, mode));
  const runner = deps.runnerPath ?? runnerDefault();

  const winPath = async (p: string): Promise<string> => {
    if (!wsl) return p;
    const converted = await deps.run("wslpath", ["-w", p]);
    return converted.ok && converted.stdout.trim() !== "" ? converted.stdout.trim() : p;
  };
  const call = (...args: string[]): Promise<ToolResult> => deps.run(schtasks, args);
  const failed = (action: string, result: ToolResult, hint?: string): ServiceResult => ({
    ok: false,
    action: `schtasks ${action}`,
    code: result.code,
    stderr: result.stderr,
    ...(hint === undefined ? {} : { hint }),
  });

  function action(spec: ServiceSpec): { command: string; args: string } {
    return taskAction({
      spec,
      taskFile: path,
      runner,
      systemRoot: deps.env.SystemRoot ?? deps.env.SYSTEMROOT ?? "C:\\Windows",
      wsl: wsl ? { sys32Win: tools?.sys32Win ?? "C:\\Windows\\System32", distro, user } : null,
    });
  }

  /**
   * `[int]State` (4 = running; the words of `schtasks` are localised), "none" when it was asked
   * and there is no such task, null when it cannot be told (PowerShell failed).
   */
  async function askTask(): Promise<{ state: number | "none" | null; disabled: boolean }> {
    const unknown = { state: null, disabled: false };
    // A PowerShell 7 parent's module path breaks the cmdlets of 5.1, as for the access lists.
    const env = Object.fromEntries(
      Object.entries(deps.env).filter(([key]) => key.toLowerCase() !== "psmodulepath"),
    );
    const result = await deps.run(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        // A disabled task that still runs reports 4, so `Enabled` is asked beside the state.
        `$t = Get-ScheduledTask -TaskName '${label}' -ErrorAction SilentlyContinue; if ($t) {'{0} {1}' -f [int]$t.State,[int]$t.Settings.Enabled} else {'none'}`,
      ],
      { env },
    );
    if (!result.ok) return unknown;
    const text = result.stdout.trim();
    if (text === "none") return { state: "none", disabled: false };
    const [, state, enabled] = /^(\d+)(?:\s+([01]))?$/.exec(text) ?? [];
    if (state === undefined) return unknown;
    return {
      state: Number(state),
      disabled: enabled === "0" || Number(state) === DISABLED_STATE,
    };
  }

  const taskState = async () => (await askTask()).state;

  /**
   * FB-112: the positive proof that Windows programs run: `whoami.exe` prints the SID, in ASCII.
   * A failure has no reliable shape (glibc gives an `.exe` it cannot run to `/bin/sh`), so no
   * SID in two tries is "no", unless one of them was a time limit.
   */
  async function windowsRuns(): Promise<"yes" | "no" | "unknown"> {
    let slow = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) await deps.sleep(1000);
      const result = await deps.run(exe("whoami"), ["/user", "/fo", "csv", "/nh"]);
      if (/S-1-[\d-]+/.test(result.stdout)) return "yes";
      if (result.timedOut) slow = true;
    }
    return slow ? "unknown" : "no";
  }

  /**
   * `IgnoreNew` drops a `/Run` that comes while the old instance still ends: wait for idle.
   * False when the task still runs at the deadline (real clock, and a cap on the polls).
   */
  async function waitIdle(): Promise<boolean> {
    const limit = deps.idleWaitMs ?? 5000;
    const deadline = Date.now() + limit;
    const maxPolls = Math.ceil(limit / IDLE_POLL_MS) + 1;
    for (let poll = 0; poll < maxPolls; poll += 1) {
      const state = await taskState();
      if (state === null) await deps.sleep(1000);
      else if (state !== 4) return true;
      else await deps.sleep(IDLE_POLL_MS);
      if (Date.now() > deadline) break;
    }
    return (await taskState()) !== 4;
  }

  async function stop(): Promise<ServiceResult> {
    const ask = async () => {
      try {
        return (await deps.requestShutdown?.()) ?? "unsupported";
      } catch {
        return "error";
      }
    };
    const idle = async (): Promise<ServiceResult> =>
      (await waitIdle())
        ? { ok: true }
        : { ok: false, action: "stop the core", code: "busy", stderr: "the task did not end" };
    const first = await ask();
    await call("/End", "/TN", label);
    if (first === "stopped" || first === "not_running") return idle();
    const second = await ask();
    if (second === "stopped" || second === "not_running") return idle();
    return {
      ok: false,
      action: "stop the core",
      code: second,
      stderr: "the core still answers after the task was ended",
    };
  }

  async function run(): Promise<ServiceResult> {
    const result = await call("/Run", "/TN", label);
    return result.ok ? { ok: true } : failed("/Run", result);
  }

  const retry = async (): Promise<string> =>
    `${schtasks} /Create /TN ${label} /XML '${(await winPath(path)).replaceAll("'", `'\\''`)}' /F`;

  return {
    kind,
    label,
    path,
    restartHint: null,
    async problem(spec) {
      if (sid === "") {
        return `cannot read the user's SID with whoami /user (${whoami.stderr || `exit ${whoami.code}`})`;
      }
      if (wsl) {
        if (tools === null) {
          return (
            "Windows programs are not callable from this distro. Turn interop on: put [interop] " +
            'enabled=true into /etc/wsl.conf and run "wsl --shutdown" in Windows. Or run ' +
            "agent-hub uninstall and install again, which then uses systemd ([boot] systemd=true in /etc/wsl.conf)."
          );
        }
        if (distro === "") return "cannot tell the WSL distro name";
      }
      return spec === undefined ? null : taskSpecProblem(spec);
    },
    async startProblem() {
      // Without `wslpath`'s answer, `schtasks` is the one of the fallback folder.
      if (wsl && (!deps.exists(schtasks) || (await windowsRuns()) === "no")) {
        return WINDOWS_NOT_CALLABLE;
      }
      let task = await askTask();
      if (task.state === null) {
        await deps.sleep(1000);
        task = await askTask();
      }
      if (task.disabled) {
        return {
          kind: "disabled",
          why: `the service (Task Scheduler task ${label}) is disabled`,
          fix: `Enable it in PowerShell with "schtasks /Change /TN ${label} /ENABLE".`,
        };
      }
      // PowerShell also says "none" when the question itself failed, so `schtasks` must agree.
      // Without a recorded label and the SID, the name asked for may not be the task's.
      if (task.state !== "none" || (deps.recordedLabel == null && sid === "")) return null;
      if (!exitedWithFailure(await call("/Query", "/TN", label))) return null;
      return {
        kind: "unregistered",
        why: `the service (Task Scheduler task ${label}) is not registered`,
        fix: "Run agent-hub install to register it again.",
      };
    },
    planInstall(spec) {
      const { command, args } = action(spec);
      return [
        `Task Scheduler logon task: ${label}`,
        `  definition ${path} (UTF-16)`,
        `  runs ${command} ${args}`,
        `  logs ${spec.outLog}, ${spec.errLog}`,
        "",
        "schtasks:",
        "  stop a running instance of the task",
        `  schtasks /Create /TN ${label} /XML ${path} /F`,
        `  schtasks /Run /TN ${label}`,
      ];
    },
    planUninstall: () => [
      `stop the core, then schtasks /End /TN ${label}`,
      `schtasks /Delete /TN ${label} /F (errors ignored)`,
      `Task definition: ${path} (${deps.exists(path) ? "delete" : "absent"})`,
    ],
    async install(spec, onStep) {
      onStep("task file");
      mkdirSync(dirname(path), { recursive: true });
      const { command, args } = action(spec);
      write(
        path,
        taskBytes(buildTaskXml({ sid, command, args, description: "agent-hub core" })),
        0o600,
      );
      onStep("schtasks");
      const stopped = await stop();
      if (!stopped.ok) return stopped;
      const xml = await winPath(path);
      let created = await call("/Create", "/TN", label, "/XML", xml, "/F");
      // A task made earlier from an elevated prompt cannot be replaced by the user: "Access is
      // denied". Removing it first sometimes works; when it does not, an administrator has to.
      if (!created.ok && /access is denied/i.test(created.stderr)) {
        const deleted = await call("/Delete", "/TN", label, "/F");
        if (deleted.ok) created = await call("/Create", "/TN", label, "/XML", xml, "/F");
        if (!created.ok) {
          return failed(
            "/Create",
            created,
            `The existing task was made with administrator rights. Remove it once in a PowerShell opened as administrator: schtasks /Delete /TN ${label} /F — then run the same command again as yourself.`,
          );
        }
      }
      if (!created.ok) {
        return failed(
          "/Create",
          created,
          wsl
            ? `Windows refused the task. To retry by hand, run this in the distro: ${await retry()}`
            : undefined,
        );
      }
      return run();
    },
    async uninstall(onStep) {
      onStep("service");
      const stopped = await stop();
      if (!stopped.ok) throw new Error(`${stopped.action}: ${stopped.stderr} (${stopped.code})`);
      const deleted = await call("/Delete", "/TN", label, "/F");
      if (!deleted.ok && (await taskState()) !== "none") {
        if (wsl && tools === null) {
          // The runner does nothing once the file is gone; Windows keeps the registration.
          onStep("task file");
          rmSync(path, { force: true });
          return [
            `The Windows task ${label} is still registered (Windows programs are not callable from this distro). Delete it in Windows: schtasks /Delete /TN ${label} /F`,
          ];
        }
        throw new Error(`schtasks /Delete failed (${deleted.code}): ${deleted.stderr}`);
      }
      onStep("task file");
      rmSync(path, { force: true });
      return [];
    },
    start: run,
    stop,
    async restart() {
      const stopped = await stop();
      return stopped.ok ? run() : stopped;
    },
    async status() {
      const state = await taskState();
      if (state === null) return { loaded: false, running: null };
      return { loaded: state !== "none", running: state === "none" ? false : state === 4 };
    },
    notes: async () => [],
  };
}
