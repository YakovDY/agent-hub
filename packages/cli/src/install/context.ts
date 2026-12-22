/**
 * The one injectable seam of `agent-hub install` / `uninstall` / `doctor` (stories 1.6, 1.11): every path comes
 * from `env.HOME` and `env.AGENT_HUB_HOME`, and every system call (launchctl, node, the built
 * core) from this context, so tests run on a temp `HOME` with a recording `launchctl` stub.
 */
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import type { WinAcl } from "@agent-hub/platform/acl";
import type { FileGuard } from "@agent-hub/platform/fs";
import {
  INTERFACE_DIR_KEY,
  type InterfaceGuards,
  installDirOf,
} from "@agent-hub/platform/interface-folder";
import type { Ipc } from "@agent-hub/platform/ipc";
import { detectLayout, type Layout, recordedPaths } from "@agent-hub/platform/layout";
import { osKind } from "@agent-hub/platform/os";
import {
  homeDir as platformHomeDir,
  stateDir as platformStateDir,
} from "@agent-hub/platform/paths";
import type { ServiceDeps, ServiceManager } from "@agent-hub/platform/service";
import { LAUNCHD_LABEL } from "@agent-hub/platform/service";
import type { TailscaleDeps } from "@agent-hub/platform/tailscale";
import type { UpdateFetchOptions } from "@agent-hub/platform/update-fetch";
import type { RunTimes, StartRunOptions } from "@agent-hub/platform/update-run";
import type { SetupLoader } from "./providers.ts";

export { LAUNCHD_LABEL };

const DEFAULT_API_PORT = 47800;
const DEFAULT_HOOK_PORT = 47801;

/** The outside world `agent-hub setup` touches; tests inject the parts they script. */
export interface SetupHost {
  /** Whether nothing listens on `port` on this machine's loopback. */
  portFree(port: number): Promise<boolean>;
  /** WSL: the text of Windows' `netstat -an` (3 s at most), or null when it cannot be had. */
  windowsNetstat(): Promise<string | null>;
  /** Opens `url` in the user's browser without a shell; false when no browser could be opened. */
  openBrowser(url: string): Promise<boolean>;
}

/** The parts of an update run a test replaces (FB-64 D4); each one defaults to the real thing. */
export interface UpdateParts {
  service: ServiceManager;
  times: RunTimes;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** The monotonic clock of the run's waits (ms). */
  mono: () => number;
  /** Public keys the manifest signature must match. */
  keys: readonly string[];
  fetch: UpdateFetchOptions;
  /** Starts the run (default: a detached process of the new version's own node). */
  start: (options: StartRunOptions) => Promise<void>;
  /** The plan text of `agent-hub install --dry-run` of a version (default: its own CLI). */
  plan: (version: string) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  /** `agent-hub install --dry-run` of a version: true when its settings step would pass. */
  dryRun: (version: string) => Promise<boolean>;
  /** `agent-hub install --yes` of a version. */
  install: (version: string) => Promise<boolean>;
  /** Step 2 of a run: the new version opens a copy of the store (default: `core --check-store`). */
  checkStore: (version: string, copy: string) => Promise<{ schema: number } | { code: string }>;
  /** The versions running session hosts use, or null when that cannot be told. */
  hostVersions: () => Promise<ReadonlySet<string> | null>;
}

export interface InstallContext {
  /** Environment the paths come from (`HOME`, `AGENT_HUB_HOME`, `AGENT_HUB_PORT_OFFSET`, `PATH`). */
  env: NodeJS.ProcessEnv;
  /** `process.version` of the node the LaunchAgent will run (e.g. `v26.13.0`). */
  nodeVersion: string;
  /** Absolute node path written to the plist's `ProgramArguments` (a bundle: through `current`). */
  nodePath: string;
  uid: number;
  /** Where this code lives (FB-98 D1): a checkout or a bundle. */
  layout: Layout;
  /** The folder that holds `node_modules`: the checkout, or a bundle's `current`. */
  repoRoot: string;
  /** The folder of the hub's packages: `<repo>/packages`, or a bundle's `current/node_modules/@agent-hub`. */
  packagesDir: string;
  /** The built core the LaunchAgent runs: `<packagesDir>/core/dist/main.js`. */
  coreMain: string;
  /** Target of the `~/.local/bin/agent-hub` link: `<packagesDir>/cli/bin/agent-hub.mjs` (a bundle: `agent-hub-bundle`). */
  cliBin: string;
  /** `process.platform` stand-in for the hook form (default: the real one). */
  platform?: string;
  /**
   * Injects the service host (FB-82 X9): `platform` picks the service kind and the link form
   * (never `platform` above, which is only the hook form), `run` records the tool calls, and so
   * on. Tests set `platform: "darwin"` so text tests read the same on every CI system.
   */
  service?: Partial<ServiceDeps>;
  /** Loads a package's `./setup`; tests inject their own (default: a dynamic import). */
  setupLoader?: SetupLoader;
  /**
   * Test overrides for a plugin's setup module, by provider id (`setupInputs.claude`: the repo
   * files it copies and checks, the built share server). The plugin validates its own keys.
   */
  setupInputs?: Record<string, Record<string, unknown>>;
  /** The `launchctl` executable. */
  launchctl: string;
  /** The Tailscale Standalone app's CLI, tried after PATH (E06 doctor). */
  tailscaleAppPath: string;
  /** The `lsof` executable (E06 doctor's listener check, macOS only). */
  lsof: string;
  /** The `netstat` executable (doctor's listener check on win32); default `%SystemRoot%\System32`. */
  netstat?: string;
  /** Test overrides of the Tailscale CLI lookup (`isExecutable`, `isFile`, `release`). */
  tailscaleFinder?: Partial<TailscaleDeps>;
  /** FB-82 X10: the win32 access-list tool (default: `icacls` and PowerShell). */
  acl?: WinAcl;
  /** FB-82 X10: the file guard the installer sets access lists through (default: the real one). */
  fileGuard?: FileGuard;
  now: () => Date;
  /** How long install and restart wait for the core's first `GET /api/meta` answer (60 s). */
  metaTimeoutMs: number;
  /** FB-82 X8: the endpoints (default: the process's own); tests inject a win32 one. */
  ipc?: Ipc;
  /** `agent-hub update`, `rollback` and `update-run`: replacements (tests). */
  updateParts?: Partial<UpdateParts>;
  /** `agent-hub setup`: replacements for the parts that touch the machine (tests). */
  setupHost?: Partial<SetupHost>;
  /** `uninstall --stop-hosts`: SIGTERM a host this long after `stop` (default 10 s; tests). */
  hostStopGraceMs?: number;
}

/** Where this file lives: a checkout or a bundle's version folder (`packages/cli/{src,dist}/install/`). */
export const LAYOUT = detectLayout(import.meta.url);
/** The folder that holds `node_modules` (the checkout, or the bundle's real version folder). */
export const REPO_ROOT = LAYOUT.root;

export function defaultInstallContext(layout: Layout = LAYOUT): InstallContext {
  const recorded = recordedPaths(layout, process.execPath);
  return {
    env: process.env,
    nodeVersion: process.version,
    nodePath: recorded.nodePath,
    uid: process.getuid?.() ?? 0,
    layout,
    repoRoot: recorded.repoRoot,
    packagesDir: recorded.packagesDir,
    coreMain: join(recorded.packagesDir, "core", "dist", "main.js"),
    // A bundle's POSIX link runs a small sh launcher that finds the bundled node: the user's
    // computer may have none on PATH. Windows runs `node <launcher>` from the `.cmd`.
    cliBin: join(
      recorded.packagesDir,
      "cli",
      "bin",
      layout.kind === "bundle" && process.platform !== "win32"
        ? "agent-hub-bundle"
        : "agent-hub.mjs",
    ),
    launchctl: "/bin/launchctl",
    tailscaleAppPath: "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    lsof: "/usr/sbin/lsof",
    now: () => new Date(),
    metaTimeoutMs: 60_000,
  };
}

export interface InstallPaths {
  /** The user's home (`env.HOME`). */
  userHome: string;
  /** `AGENT_HUB_HOME`, default `<HOME>/.agent-hub`. */
  stateDir: string;
  binDir: string;
  logsDir: string;
  backupDir: string;
  /** Session host sockets (E02). */
  hostsDir: string;
  hostToken: string;
  config: string;
  manifest: string;
  launchdErrLog: string;
  launchdOutLog: string;
  /** Logs of every service kind but launchd. */
  serviceErrLog: string;
  serviceOutLog: string;
  launchAgentsDir: string;
  plist: string;
  linkDir: string;
  link: string;
}

/** The OS the service and the link are made for (`ctx.service.platform`, else the real one). */
export function hostPlatform(ctx: InstallContext): "darwin" | "linux" | "win32" {
  return osKind(ctx.service?.platform ?? process.platform);
}

export function installPaths(ctx: InstallContext): InstallPaths {
  const userHome = resolve(platformHomeDir({ env: ctx.env }));
  const stateDir = platformStateDir({ env: ctx.env });
  const logsDir = join(stateDir, "logs");
  const launchAgentsDir = join(userHome, "Library", "LaunchAgents");
  const linkDir = join(userHome, ".local", "bin");
  return {
    userHome,
    stateDir,
    binDir: join(stateDir, "bin"),
    logsDir,
    backupDir: join(stateDir, "backup"),
    hostsDir: join(stateDir, "hosts"),
    hostToken: join(stateDir, "host.token"),
    config: join(stateDir, "config.json"),
    manifest: join(stateDir, "install-manifest.json"),
    launchdOutLog: join(logsDir, "launchd.out.log"),
    launchdErrLog: join(logsDir, "launchd.err.log"),
    serviceOutLog: join(logsDir, "service.out.log"),
    serviceErrLog: join(logsDir, "service.err.log"),
    launchAgentsDir,
    plist: join(launchAgentsDir, `${LAUNCHD_LABEL}.plist`),
    linkDir,
    link: join(linkDir, hostPlatform(ctx) === "win32" ? "agent-hub.cmd" : "agent-hub"),
  };
}

/**
 * The `config.json` keys the installer needs, with the core's defaults (mirrored here: the CLI
 * does not import the core). Ports include `AGENT_HUB_PORT_OFFSET`.
 */
export interface InstallConfig {
  apiPort: number;
  hookPort: number;
  portOffset: number;
}

export class InstallConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstallConfigError";
  }
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findOnPath(name: string, pathVar: string | undefined): string | null {
  for (const dir of (pathVar ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function readPort(raw: Record<string, unknown>, key: string, fallback: number): number {
  const value = raw[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 65535) {
    throw new InstallConfigError(`config.json ${key} must be an integer from 0 to 65535`);
  }
  return value;
}

/** Reads ports and the offset; throws `InstallConfigError` on an unusable value. */
export function readInstallConfig(ctx: InstallContext, paths: InstallPaths): InstallConfig {
  const rawOffset = ctx.env.AGENT_HUB_PORT_OFFSET;
  let portOffset = 0;
  if (rawOffset !== undefined && rawOffset !== "") {
    if (!/^\d+$/.test(rawOffset) || Number(rawOffset) > 65535) {
      throw new InstallConfigError("AGENT_HUB_PORT_OFFSET must be an integer from 0 to 65535");
    }
    portOffset = Number(rawOffset);
  }
  let raw: Record<string, unknown> = {};
  if (existsSync(paths.config)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(paths.config, "utf8"));
    } catch {
      throw new InstallConfigError(`${paths.config} is not valid JSON`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new InstallConfigError(`${paths.config} must hold a JSON object`);
    }
    raw = parsed as Record<string, unknown>;
  }
  const apiBase = readPort(raw, "apiPort", DEFAULT_API_PORT);
  const hookBase = readPort(raw, "hookPort", DEFAULT_HOOK_PORT);
  const apiPort = apiBase === 0 ? 0 : apiBase + portOffset;
  const hookPort = hookBase === 0 ? 0 : hookBase + portOffset;
  if (apiPort > 65535 || hookPort > 65535) {
    throw new InstallConfigError("a port plus AGENT_HUB_PORT_OFFSET is above 65535");
  }
  return { apiPort, hookPort, portOffset };
}

/** `remoteOrigin` of `config.json` when it is a string, else null (a missing or odd file too). */
export function readRemoteOrigin(paths: InstallPaths): string | null {
  try {
    const parsed = JSON.parse(readFileSync(paths.config, "utf8")) as { remoteOrigin?: unknown };
    return typeof parsed.remoteOrigin === "string" ? parsed.remoteOrigin : null;
  } catch {
    return null;
  }
}

/** The raw `interfaceDir` of `config.json`; undefined when absent or the file is unusable. */
export function readInterfaceDir(paths: InstallPaths): unknown {
  try {
    const parsed = JSON.parse(readFileSync(paths.config, "utf8")) as Record<string, unknown>;
    return parsed[INTERFACE_DIR_KEY];
  } catch {
    return undefined;
  }
}

/** What an interface folder may not be nor contain, as the core judges it (FB-106). */
export function interfaceGuards(ctx: InstallContext): InterfaceGuards {
  const { userHome, stateDir } = installPaths(ctx);
  return { homeDir: userHome, stateDir, installDir: installDirOf(ctx.layout) };
}
