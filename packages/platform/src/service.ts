/**
 * ServiceManager (FB-82 X9): starting the core by itself at logon, per OS, behind one interface.
 * launchd (macOS), a Task Scheduler logon task (Windows), a systemd user unit (Linux) and a
 * Windows logon task that runs the core inside a WSL distro. Per user, no admin rights, no stored
 * password. Every tool call goes through an injectable runner, so each OS branch is tested on any
 * host. Session hosts must outlive a stop of the core on every OS.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { release as osRelease } from "node:os";
import { osKind } from "./os.ts";
import { launchdManager } from "./service-launchd.ts";

export { buildPlist, LAUNCHD_LABEL, launchdPath } from "./service-launchd.ts";
export { definitionNodePath } from "./service-read.ts";
export { WINDOWS_NOT_CALLABLE } from "./service-task.ts";

import { systemdManager } from "./service-systemd.ts";
import { isWsl, taskManager, wslTools } from "./service-task.ts";

export type ServiceKind = "launchd" | "task-scheduler" | "systemd-user" | "wsl-task";

export interface ServiceSpec {
  nodePath: string;
  coreMain: string;
  stateDir: string;
  /** A binary whose directory leads the service PATH (a plugin's agent CLI); null for none. */
  pathBin: string | null;
  portOffset: number;
  outLog: string;
  errLog: string;
}

export type ServiceResult =
  | { ok: true }
  | { ok: false; action: string; code: string; stderr: string; hint?: string };

export interface ServiceStatus {
  loaded: boolean;
  /** null when the manager cannot tell. */
  running: boolean | null;
}

/**
 * FB-112: why the core certainly could not be started again once it is stopped. `windows`: a WSL
 * distro that cannot call Windows programs; `unregistered`: no task or unit; `disabled`: a
 * disabled task or a masked unit; `unreachable`: the service manager itself does not answer.
 * `why` is the fact, `fix` what the user does.
 */
export interface StartProblem {
  kind: "windows" | "unregistered" | "disabled" | "unreachable";
  why: string;
  fix: string;
}

export interface ServiceManager {
  kind: ServiceKind;
  label: string;
  /** The plist, unit or task XML. */
  path: string;
  /** Why it cannot be used here, or null. launchd: always null, no call. */
  problem(spec?: ServiceSpec): Promise<string | null>;
  /**
   * Asked before a running core is stopped (FB-112). Null when it can be started again, and also
   * when that cannot be told: only a certain "no" holds anything back. launchd: always null.
   */
  startProblem(): Promise<StartProblem | null>;
  planInstall(spec: ServiceSpec): string[];
  planUninstall(): string[];
  /** `onStep` names the step about to run, for "failed at <step>". */
  install(spec: ServiceSpec, onStep: (step: string) => void): Promise<ServiceResult>;
  /** Errors of "not loaded" are ignored; anything else throws. */
  /** Returns notes to print (normally none). */
  uninstall(onStep: (step: string) => void): Promise<string[]>;
  start(): Promise<ServiceResult>;
  stop(): Promise<ServiceResult>;
  restart(): Promise<ServiceResult>;
  status(): Promise<ServiceStatus>;
  /** Printed after a successful install. */
  notes(): Promise<string[]>;
  /** The OS's own restart command (macOS only), or null. */
  restartHint: string | null;
}

export interface ToolResult {
  ok: boolean;
  /** Exit code, or the spawn error code. */
  code: string;
  stdout: string;
  stderr: string;
  /** The runner ended it at its time limit: it may work another time. */
  timedOut?: boolean;
}

export interface ToolOptions {
  timeoutMs?: number;
  /** The whole environment of the program; absent: this process's own. */
  env?: NodeJS.ProcessEnv;
}

export type ToolRunner = (
  file: string,
  args: readonly string[],
  options?: ToolOptions,
) => Promise<ToolResult>;

/** Runs a program to completion (30 s by default). Never throws. */
export function runTool(
  file: string,
  args: readonly string[],
  options: ToolOptions = {},
): Promise<ToolResult> {
  return new Promise((done) => {
    try {
      execFile(
        file,
        [...args],
        {
          timeout: options.timeoutMs ?? 30_000,
          windowsHide: true,
          ...(options.env === undefined ? {} : { env: options.env }),
        },
        (error, stdout, stderr) => {
          if (!error) {
            done({ ok: true, code: "0", stdout: String(stdout), stderr: String(stderr) });
            return;
          }
          done({
            ok: false,
            code: String(error.code ?? "error"),
            stdout: String(stdout),
            stderr: String(stderr).trim(),
            ...(error.killed === true ? { timedOut: true } : {}),
          });
        },
      );
    } catch (error) {
      done({ ok: false, code: "error", stdout: "", stderr: String(error) });
    }
  });
}

export type ShutdownAnswer = "stopped" | "not_running" | "unsupported" | "timeout";

export interface ServiceDeps {
  /** `process.platform` stand-in. */
  platform?: string;
  env?: NodeJS.ProcessEnv;
  /** The user's home. */
  homeDir: string;
  stateDir: string;
  uid?: number;
  /** The `launchctl` executable (default `/bin/launchctl`). */
  launchctl?: string;
  run?: ToolRunner;
  /** Kernel release (WSL names `microsoft`). */
  release?: () => string;
  exists?: (path: string) => boolean;
  /** Atomic file write; the CLI passes its own. */
  writeFile?: (path: string, bytes: Buffer, mode: number) => void;
  sleep?: (ms: number) => Promise<void>;
  /** Asks the running core to stop (the CLI's `requestShutdown`); tasks use it. */
  requestShutdown?: () => Promise<ShutdownAnswer>;
  /** The manifest's recorded path and label: used for systemd and tasks. */
  recordedPath?: string | null;
  recordedLabel?: string | null;
  /** `service-runner.js` (default: the sibling of this module). */
  runnerPath?: string;
  /** How long a task is waited for to go idle (default 5 s). */
  idleWaitMs?: number;
}

/** True when the text holds an ASCII control character (a unit or task file cannot hold it). */
export function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export const defaultSleep = (ms: number): Promise<void> =>
  new Promise((done) => setTimeout(done, ms));

/** The same deps with every default filled in. */
export interface ResolvedDeps extends ServiceDeps {
  env: NodeJS.ProcessEnv;
  run: ToolRunner;
  release: () => string;
  exists: (path: string) => boolean;
  sleep: (ms: number) => Promise<void>;
}

export function resolveDeps(deps: ServiceDeps): ResolvedDeps {
  return {
    ...deps,
    env: deps.env ?? process.env,
    run: deps.run ?? runTool,
    release: deps.release ?? osRelease,
    exists: deps.exists ?? existsSync,
    sleep: deps.sleep ?? defaultSleep,
  };
}

/** The kind this host uses: launchd, a Task Scheduler task, a WSL task or a systemd user unit. */
export async function detectServiceKind(deps: ServiceDeps): Promise<ServiceKind> {
  const os = osKind(deps.platform);
  if (os === "darwin") return "launchd";
  if (os === "win32") return "task-scheduler";
  const resolved = resolveDeps(deps);
  if (isWsl(resolved) && (await wslTools(resolved)) !== null) return "wsl-task";
  return "systemd-user";
}

export async function serviceManager(
  kind: ServiceKind,
  deps: ServiceDeps,
): Promise<ServiceManager> {
  const resolved = resolveDeps(deps);
  if (kind === "launchd") return launchdManager(resolved);
  if (kind === "systemd-user") return systemdManager(resolved);
  return taskManager(kind, resolved);
}
