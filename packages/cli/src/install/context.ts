/**
 * The one injectable seam of `agent-hub install` / `uninstall` / `doctor` (stories 1.6, 1.11): every path comes
 * from `env.HOME` and `env.AGENT_HUB_HOME`, and every system call (launchctl, node, the built
 * core) from this context, so tests run on a temp `HOME` with a recording `launchctl` stub.
 */
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPaths,
  homeDir as platformHomeDir,
  stateDir as platformStateDir,
} from "@agent-hub/platform/paths";

export const LAUNCHD_LABEL = "local.agent-hub.core";
const DEFAULT_API_PORT = 47800;
const DEFAULT_HOOK_PORT = 47801;

export interface InstallContext {
  /** Environment the paths come from (`HOME`, `AGENT_HUB_HOME`, `AGENT_HUB_PORT_OFFSET`, `PATH`). */
  env: NodeJS.ProcessEnv;
  /** `process.version` of the node the LaunchAgent will run (e.g. `v26.13.0`). */
  nodeVersion: string;
  /** Absolute node path written to the plist's `ProgramArguments`. */
  nodePath: string;
  uid: number;
  /** The agent-hub checkout. */
  repoRoot: string;
  /** The built core the LaunchAgent runs: `<repo>/packages/core/dist/main.js`. */
  coreMain: string;
  /**
   * The built share server registered as the user-scope MCP server `agent-hub` (E02 story 6):
   * `<repo>/packages/mcp-share/dist/main.js`.
   */
  mcpShareMain: string;
  /** Target of the `~/.local/bin/agent-hub` link: `<repo>/packages/cli/bin/agent-hub.mjs`. */
  cliBin: string;
  /** Shim source copied to `<stateDir>/bin/agent-hub-hook`. */
  shimSource: string;
  /** Node shim source copied to `<stateDir>/bin/agent-hub-hook.mjs` (win32 hook form). */
  nodeShimSource: string;
  /** `process.platform` stand-in for the hook form (default: the real one). */
  platform?: string;
  /** `packages/hook-shim/events.json`. */
  eventsPath: string;
  /** Doctor's version baseline: `packages/provider-claude/src/supported-versions.json`. */
  supportedVersionsPath: string;
  /** The installed Agent SDK's `package.json` (doctor's `sdk.version`). */
  sdkPackagePath: string;
  /** Recorded fixtures by Claude version: `<repo>/packages/core/fixtures/claude-<version>/…`. */
  fixturesDir: string;
  /** The `launchctl` executable. */
  launchctl: string;
  /** The Tailscale Standalone app's CLI, tried after PATH (E06 doctor). */
  tailscaleAppPath: string;
  /** The `lsof` executable (E06 doctor's listener check). */
  lsof: string;
  now: () => Date;
  /** How long install waits for `GET /api/meta` after `bootstrap` (10 s). */
  metaTimeoutMs: number;
  /** `uninstall --stop-hosts`: SIGTERM a host this long after `stop` (default 10 s; tests). */
  hostStopGraceMs?: number;
}

/** The checkout this file belongs to (`packages/cli/{src,dist}/install/context.*`). */
export const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url)).replace(/\/$/, "");

export function defaultInstallContext(): InstallContext {
  return {
    env: process.env,
    nodeVersion: process.version,
    nodePath: process.execPath,
    uid: process.getuid?.() ?? 0,
    repoRoot: REPO_ROOT,
    coreMain: join(REPO_ROOT, "packages", "core", "dist", "main.js"),
    mcpShareMain: join(REPO_ROOT, "packages", "mcp-share", "dist", "main.js"),
    cliBin: join(REPO_ROOT, "packages", "cli", "bin", "agent-hub.mjs"),
    shimSource: join(REPO_ROOT, "packages", "hook-shim", "agent-hub-hook"),
    nodeShimSource: join(REPO_ROOT, "packages", "hook-shim", "agent-hub-hook.mjs"),
    eventsPath: join(REPO_ROOT, "packages", "hook-shim", "events.json"),
    supportedVersionsPath: join(
      REPO_ROOT,
      "packages",
      "provider-claude",
      "src",
      "supported-versions.json",
    ),
    sdkPackagePath: join(
      REPO_ROOT,
      "node_modules",
      "@anthropic-ai",
      "claude-agent-sdk",
      "package.json",
    ),
    fixturesDir: join(REPO_ROOT, "packages", "core", "fixtures"),
    launchctl: "/bin/launchctl",
    tailscaleAppPath: "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    lsof: "/usr/sbin/lsof",
    now: () => new Date(),
    metaTimeoutMs: 10_000,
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
  shim: string;
  /** The Node shim (`<shim>.mjs`), used on the exec hook form. */
  nodeShim: string;
  hookToken: string;
  /** Session host sockets (E02). */
  hostsDir: string;
  hostToken: string;
  config: string;
  manifest: string;
  launchdErrLog: string;
  launchdOutLog: string;
  claudeDir: string;
  settings: string;
  launchAgentsDir: string;
  plist: string;
  linkDir: string;
  link: string;
}

function expandAgainst(path: string, userHome: string): string {
  return createPaths({ env: {}, homedir: () => userHome }).expandHome(path);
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
    shim: join(stateDir, "bin", "agent-hub-hook"),
    nodeShim: join(stateDir, "bin", "agent-hub-hook.mjs"),
    hookToken: join(stateDir, "hook.token"),
    hostsDir: join(stateDir, "hosts"),
    hostToken: join(stateDir, "host.token"),
    config: join(stateDir, "config.json"),
    manifest: join(stateDir, "install-manifest.json"),
    launchdOutLog: join(logsDir, "launchd.out.log"),
    launchdErrLog: join(logsDir, "launchd.err.log"),
    claudeDir: join(userHome, ".claude"),
    settings: join(userHome, ".claude", "settings.json"),
    launchAgentsDir,
    plist: join(launchAgentsDir, `${LAUNCHD_LABEL}.plist`),
    linkDir,
    link: join(linkDir, "agent-hub"),
  };
}

/**
 * The three `config.json` keys the installer needs, with the core's defaults (mirrored here:
 * the CLI does not import the core). Ports include `AGENT_HUB_PORT_OFFSET`.
 */
export interface InstallConfig {
  apiPort: number;
  hookPort: number;
  portOffset: number;
  /** Absolute path, or null when no `claude` was found. */
  claudeBin: string | null;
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

/** Reads ports, offset and `claudeBin`; throws `InstallConfigError` on an unusable value. */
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

  let claudeBin: string | null;
  const configured = raw.claudeBin;
  if (configured !== undefined) {
    if (typeof configured !== "string" || configured.length === 0) {
      throw new InstallConfigError("config.json claudeBin must be a non-empty string");
    }
    const expanded = expandAgainst(configured, paths.userHome);
    claudeBin = isAbsolute(expanded) ? expanded : findOnPath(expanded, ctx.env.PATH);
  } else {
    const local = join(paths.userHome, ".local", "bin", "claude");
    claudeBin = existsSync(local) ? local : findOnPath("claude", ctx.env.PATH);
  }
  return { apiPort, hookPort, portOffset, claudeBin };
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
