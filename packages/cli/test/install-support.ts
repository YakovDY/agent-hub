/**
 * Installer test support (story 1.6): a temp `HOME`, a `launchctl` stub that appends its
 * argv to `calls.log`, a fake `claude`, a fake built core, a scripted `Io`, and a port-offset
 * picker inside 1600–1699. Nothing here touches the real `~/.claude`, `~/.agent-hub` or
 * `~/Library/LaunchAgents`.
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
import { defaultInstallContext, type InstallContext } from "../src/install/context.ts";
import type { Io } from "../src/io.ts";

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
  /** Fake `claude`: `--version` prints a version, `agents` prints `[]`. */
  claude: string;
  /** Fake built core (`packages/core/dist/main.js` role). */
  coreMain: string;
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
  writeScript(
    claude,
    'case "$1" in --version) echo "2.1.333 (Claude Code)" ;; agents) echo "[]" ;; esac\nexit 0',
  );
  const coreMain = join(root, "core-dist-main.js");
  writeFileSync(coreMain, "// fake built core\n");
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
    coreMain,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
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
    launchctl: t.launchctl,
    metaTimeoutMs: 10_000,
    ...overrides,
  };
}

export function readCalls(t: TempHome): string[] {
  if (!existsSync(t.callsLog)) return [];
  return readFileSync(t.callsLog, "utf8").split("\n").filter(Boolean);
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
 * A random even offset in `[low, high]` (inside 1600–1699, the range this worktree may use)
 * whose API and hook ports are both free.
 */
export async function freeInstallOffset(low = 1600, high = 1699): Promise<number> {
  if (low < 1600 || high > 1699) throw new Error("offsets must stay inside 1600–1699");
  const even = Array.from({ length: high - low + 1 }, (_, i) => low + i).filter((n) => n % 2 === 0);
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const offset = even[Math.floor(Math.random() * even.length)] ?? low;
    if ((await canBind(BASE_API + offset)) && (await canBind(BASE_HOOK + offset))) return offset;
  }
  throw new Error("no free port pair in the offset range");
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
