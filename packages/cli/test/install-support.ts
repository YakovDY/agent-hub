/**
 * Installer test support (story 1.6): a temp `HOME`, a `launchctl` stub that appends its
 * argv to `calls.log`, a fake `claude`, a fake built core and share server, a scripted `Io`,
 * and a claim-file port-offset picker. Nothing here
 * touches the real `~/.claude`, `~/.claude.json`, `~/.agent-hub` or `~/Library/LaunchAgents`.
 *
 * The fake `claude` (E02 story 6) also plays `mcp get|add|remove`: each `mcp` call is appended
 * to `claude-calls.log` (in a temp dir beside `root`); the registration lives in
 * `mcp-agent-hub.txt` there (absent → `get` exits 1;
 * `add` writes its argv there; `get` prints it; `remove` deletes it). `mcp-add-fails` makes
 * `add` exit 1. It never writes `~/.claude.json`.
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { defaultInstallContext, type InstallContext, REPO_ROOT } from "../src/install/context.ts";
import type { Io } from "../src/io.ts";

/** Claude's repo files, as its setup defaults to them (tests read them directly). */
export const EVENTS_PATH = join(REPO_ROOT, "packages", "hook-shim", "events.json");
export const SHIM_SOURCE = join(REPO_ROOT, "packages", "hook-shim", "agent-hub-hook");
export const SUPPORTED_VERSIONS_PATH = join(
  REPO_ROOT,
  "packages",
  "provider-claude",
  "src",
  "supported-versions.json",
);

/** `ctx` with extra test inputs for Claude's setup (`setupInputs.claude`) merged over its own. */
export function withClaudeInputs(
  ctx: InstallContext,
  inputs: Record<string, unknown>,
): InstallContext {
  return {
    ...ctx,
    setupInputs: { ...ctx.setupInputs, claude: { ...ctx.setupInputs?.claude, ...inputs } },
  };
}

export interface TempHome {
  /** Temp root holding everything below. */
  root: string;
  /** The fake user home (`HOME`). */
  home: string;
  /** `<home>/.agent-hub`. */
  stateDir: string;
  settings: string;
  plist: string;
  link: string;
  /** Where the stub `launchctl` appends one line per call. */
  callsLog: string;
  launchctl: string;
  /** Fake `claude`: `--version` prints a version, `agents` prints `[]`, `mcp …` as above. */
  claude: string;
  /** Where the fake `claude` appends one line per `mcp` call. */
  claudeCallsLog: string;
  /** The fake `claude`'s `agent-hub` MCP registration (its `mcp add` argv). */
  mcpState: string;
  /** Present: the fake `claude mcp add` fails. */
  mcpAddFails: string;
  /** Fake built core (`packages/core/dist/main.js` role). */
  coreMain: string;
  /** Fake built share server (`packages/mcp-share/dist/main.js` role). */
  mcpShareMain: string;
  /** Recording stub `lsof` (appends argv to `lsof-calls.log`, prints no rows, exits 1). */
  lsof: string;
  lsofCallsLog: string;
  /** A path that does not exist: the Tailscale app CLI is never found in tests. */
  tailscaleAppPath: string;
  cleanup(): void;
}

function writeScript(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

export function createTempHome(): TempHome {
  // realpath: macOS tmpdir is under /var -> /private/var. Short names: admin.sock ≤ 103 bytes.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ahi-")));
  const home = join(root, "h");
  const stub = join(root, "stub");
  mkdirSync(home);
  mkdirSync(stub);
  const callsLog = join(root, "calls.log");
  const launchctl = join(stub, "launchctl");
  // Like the real one, `bootout` of a service that is not loaded fails (exit 3).
  writeScript(
    launchctl,
    `printf '%s\\n' "$*" >> '${callsLog}'\ncase "$1" in bootout) exit 3 ;; esac\nexit 0`,
  );
  const claude = join(stub, "claude");
  // Outside `root`: a refused run must leave `tree(root)` unchanged although `mcp get` ran.
  const claudeState = realpathSync(mkdtempSync(join(tmpdir(), "ahc-")));
  const claudeCallsLog = join(claudeState, "claude-calls.log");
  const mcpState = join(claudeState, "mcp-agent-hub.txt");
  const mcpAddFails = join(claudeState, "mcp-add-fails");
  writeScript(
    claude,
    [
      'case "$1" in',
      '  --version) echo "2.1.333 (Claude Code)" ;;',
      '  agents) echo "[]" ;;',
      "  mcp)",
      `    printf '%s\\n' "$*" >> '${claudeCallsLog}'`,
      '    case "$2" in',
      `      get) if [ -f '${mcpState}' ]; then cat '${mcpState}'; else echo "No MCP server found with name: $3" >&2; exit 1; fi ;;`,
      `      add) if [ -f '${mcpAddFails}' ]; then echo "add failed" >&2; exit 1; fi; printf '%s\\n' "$*" > '${mcpState}' ;;`,
      `      remove) if [ -f '${mcpState}' ]; then rm -f '${mcpState}'; else echo "No MCP server found" >&2; exit 1; fi ;;`,
      "    esac ;;",
      "esac",
      "exit 0",
    ].join("\n"),
  );
  const lsofCallsLog = join(root, "lsof-calls.log");
  const lsof = join(stub, "lsof");
  writeScript(lsof, `printf '%s\\n' "$*" >> '${lsofCallsLog}'\nexit 1`);
  const coreMain = join(root, "core-dist-main.js");
  writeFileSync(coreMain, "// fake built core\n");
  const mcpShareMain = join(root, "mcp-share-dist-main.js");
  writeFileSync(mcpShareMain, "// fake built share server\n");
  const stateDir = join(home, ".agent-hub");
  return {
    root,
    home,
    stateDir,
    settings: join(home, ".claude", "settings.json"),
    plist: join(home, "Library", "LaunchAgents", "local.agent-hub.core.plist"),
    link: join(home, ".local", "bin", "agent-hub"),
    callsLog,
    launchctl,
    claude,
    claudeCallsLog,
    mcpState,
    mcpAddFails,
    coreMain,
    mcpShareMain,
    lsof,
    lsofCallsLog,
    tailscaleAppPath: join(root, "no-such-tailscale"),
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
      rmSync(claudeState, { recursive: true, force: true });
    },
  };
}

/** Writes `<stateDir>/config.json` pointing `claudeBin` at the fake `claude`. */
export function writeConfig(t: TempHome, extra: Record<string, unknown> = {}): void {
  mkdirSync(t.stateDir, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(t.stateDir, "config.json"),
    `${JSON.stringify({ claudeBin: t.claude, ...extra })}\n`,
  );
}

/** A context on the temp home: real shim, events and CLI bin; stub launchctl; fake core. */
export function testContext(
  t: TempHome,
  offset: number,
  overrides: Partial<InstallContext> = {},
): InstallContext {
  if (!t.home.startsWith(realpathSync(tmpdir()))) throw new Error("test HOME must be a temp dir");
  const base = defaultInstallContext();
  return {
    ...base,
    env: { HOME: t.home, AGENT_HUB_PORT_OFFSET: String(offset), PATH: "/usr/bin:/bin" },
    nodeVersion: "v26.13.0",
    nodePath: process.execPath,
    coreMain: t.coreMain,
    setupInputs: { claude: { mcpShareMain: t.mcpShareMain } },
    launchctl: t.launchctl,
    // The service kind and the link form follow this, not the real OS (FB-82 X9).
    service: { platform: "darwin" },
    lsof: t.lsof,
    tailscaleAppPath: t.tailscaleAppPath,
    metaTimeoutMs: 10_000,
    ...overrides,
  };
}

export function readCalls(t: TempHome): string[] {
  if (!existsSync(t.callsLog)) return [];
  return readFileSync(t.callsLog, "utf8").split("\n").filter(Boolean);
}

/** The fake `claude`'s `mcp` calls, one argv line each. */
export function readClaudeCalls(t: TempHome): string[] {
  if (!existsSync(t.claudeCallsLog)) return [];
  return readFileSync(t.claudeCallsLog, "utf8").split("\n").filter(Boolean);
}

export interface FakeIo {
  io: Io;
  out: string[];
  err: string[];
  questions: string[];
  text(): string;
}

export function fakeIo(options: { tty?: boolean; answers?: string[] } = {}): FakeIo {
  const out: string[] = [];
  const err: string[] = [];
  const questions: string[] = [];
  const answers = [...(options.answers ?? [])];
  return {
    io: {
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      isTty: options.tty ?? false,
      ask: async (question) => {
        questions.push(question);
        return answers.shift() ?? "";
      },
    },
    out,
    err,
    questions,
    text: () => `${out.join("")}${err.join("")}`,
  };
}

/**
 * Every entry under `dir`: relative path → file bytes (hex), `link:<target>` or `dir`. Used to
 * prove that a refused run changed nothing.
 */
export function tree(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!existsSync(dir)) return result;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const full = join(entry.parentPath, entry.name);
    const rel = relative(dir, full);
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) result[rel] = `link:${readlinkSync(full)}`;
    else if (stat.isDirectory()) result[rel] = `dir:${(stat.mode & 0o777).toString(8)}`;
    else if (stat.isSocket()) result[rel] = "socket";
    else {
      result[rel] =
        `${(stat.mode & 0o777).toString(8)}:${readFileSync(full).toString("hex")}:${stat.mtimeMs}`;
    }
  }
  return result;
}

export function modeOf(path: string): number {
  return lstatSync(path).mode & 0o777;
}

const BASE_API = 47800;
const BASE_HOOK = 47801;

function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1" }, () => server.close(() => resolve(true)));
  });
}

/**
 * A port offset whose API and hook ports are both free and claimed by this process. Test
 * processes (parallel files, other worktrees) share one claim directory in the OS temp dir: a
 * port is taken by creating `<port>.claim` exclusively (holding the owner's pid; a dead owner's
 * claim is stale), so two runs never pick the same port, whatever the timing. Offsets 2-1349
 * keep both ports in 47802-49150, below the OS's ephemeral range (client sockets and `:0`
 * listeners never land there) and never 0 (47800/47801). Claims are released at process exit.
 */
const CLAIM_DIR = join(tmpdir(), "agent-hub-test-ports");
const claimed = new Set<string>();

function claimFile(port: number): string {
  return join(CLAIM_DIR, `${port}.claim`);
}

function claimPort(port: number): boolean {
  const file = claimFile(port);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" });
      claimed.add(file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
      let owner = 0;
      try {
        owner = Number(readFileSync(file, "utf8"));
      } catch {
        continue; // gone meanwhile: retry the claim
      }
      let alive = owner > 0;
      if (alive) {
        try {
          process.kill(owner, 0);
        } catch (killError) {
          alive = (killError as NodeJS.ErrnoException).code === "EPERM";
        }
      }
      if (alive) return false;
      rmSync(file, { force: true });
    }
  }
  return false;
}

function releaseClaims(): void {
  for (const file of claimed) rmSync(file, { force: true });
  claimed.clear();
}

async function osFreeOffset(steps: readonly number[]): Promise<number> {
  mkdirSync(CLAIM_DIR, { recursive: true });
  if (claimed.size === 0) process.once("exit", releaseClaims);
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const offset = 2 + Math.floor(Math.random() * (1348 - Math.max(0, ...steps)));
    const ports = [0, ...steps].flatMap((step) => [
      BASE_API + offset + step,
      BASE_HOOK + offset + step,
    ]);
    const taken: number[] = [];
    if (!ports.every((port) => claimPort(port) && taken.push(port) > 0)) {
      for (const port of taken) {
        rmSync(claimFile(port), { force: true });
        claimed.delete(claimFile(port));
      }
      continue;
    }
    if ((await Promise.all(ports.map(canBind))).every(Boolean)) return offset;
    // Held by an unrelated program: the claims stay (never retried by this run).
  }
  throw new Error("no free port pair");
}

/**
 * A free offset (API and hook ports claimed and checked free); never 0. `steps`: the pairs that
 * many ports further are claimed too, for a test that expects the setup to take one of them.
 */
export function freeInstallOffset(steps: readonly number[] = []): Promise<number> {
  return osFreeOffset(steps);
}

/** Settings fixtures for the byte-equality round trip (story note: absent, `{}`, foreign). */
export const FOREIGN_SETTINGS = `{
    "model": "opus",
    "permissions": {"allow": ["Bash(git status)"], "deny": []},
    "hooks": {
        "PreToolUse": [
            {"matcher": "Bash", "hooks": [{"type": "command", "command": "/usr/local/bin/guard.sh", "timeout": 5}]}
        ],
        "Stop": [
            {"hooks": [{"type": "command", "command": "afplay /System/Library/Sounds/Glass.aiff"}]}
        ],
        "SubagentStop": [
            {"hooks": [{"type": "command", "command": "echo done"}]}
        ]
    },
    "statusLine": {"type": "command", "command": "~/.claude/statusline.sh"}
}`;
