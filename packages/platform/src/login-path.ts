/**
 * The user's login-shell PATH (as VS Code's "resolving shell environment"). A core started by
 * launchd, systemd or a logon task has only a short PATH, so the agents it launches cannot find
 * node (nvm), ddev, composer or gh. `resolveLoginPath` asks `$SHELL -ilc` once; `applyLoginPath`
 * merges the answer into an environment. Never throws; failures return a code, never the PATH
 * (it may name client folders).
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, delimiter, isAbsolute } from "node:path";
import { type OsKind, osKind } from "./os.ts";

export const LOGIN_PATH_TIMEOUT_MS = 4000;
const MAX_OUTPUT = 256 * 1024;

export type LoginPathResult = { ok: true; path: string } | { ok: false; code: string };

export interface LoginPathOptions {
  env?: NodeJS.ProcessEnv;
  platform?: string;
  timeoutMs?: number;
  /** Test seam; default `existsSync`. */
  exists?: (path: string) => boolean;
}

/** Only macOS and Linux (WSL included): a Windows logon task has the user's own environment. */
export function loginPathApplies(platform: string = process.platform): boolean {
  const kind: OsKind = osKind(platform);
  return kind === "darwin" || kind === "linux";
}

/** Entries of `current` first, then the absolute, new entries of `login`; no empty ones. */
export function mergePath(current: string, login: string, sep: string = delimiter): string {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (entry: string, requireAbsolute: boolean): void => {
    if (entry === "" || seen.has(entry)) return;
    if (requireAbsolute && !isAbsolute(entry)) return;
    seen.add(entry);
    out.push(entry);
  };
  for (const entry of current.split(sep)) add(entry, false);
  for (const entry of login.split(sep)) add(entry, true);
  return out.join(sep);
}

export function resolveLoginPath(options: LoginPathOptions = {}): Promise<LoginPathResult> {
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const kind = osKind(options.platform);
  const fallback = kind === "darwin" ? "/bin/zsh" : "/bin/bash";
  const shell = env.SHELL && isAbsolute(env.SHELL) && exists(env.SHELL) ? env.SHELL : fallback;
  if (!isAbsolute(shell) || !exists(shell)) return Promise.resolve({ ok: false, code: "no_shell" });
  const id = randomBytes(8).toString("hex");
  const open = `__AH_${id}_BEGIN__`;
  const close = `__AH_${id}_END__`;
  const command =
    basename(shell) === "fish"
      ? `printf '%s' '${open}'(string join : $PATH)'${close}'`
      : `printf '%s' '${open}'"$PATH"'${close}'`;
  const childEnv: Record<string, string> = { TERM: "dumb", SHELL: shell };
  for (const key of ["HOME", "USER", "LOGNAME", "LANG", "PATH"]) {
    const value = env[key];
    if (value !== undefined) childEnv[key] = value;
  }
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let timer: NodeJS.Timeout | undefined;
    const done = (result: LoginPathResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, ["-ilc", command], {
        env: childEnv,
        stdio: ["ignore", "pipe", "ignore"],
        detached: true,
      });
    } catch {
      done({ ok: false, code: "spawn_failed" });
      return;
    }
    const killGroup = (): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    timer = setTimeout(() => {
      done({ ok: false, code: "timeout" });
      killGroup();
    }, options.timeoutMs ?? LOGIN_PATH_TIMEOUT_MS);
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < MAX_OUTPUT) stdout += String(chunk);
    });
    child.on("error", () => done({ ok: false, code: "spawn_failed" }));
    child.on("close", (code) => {
      const start = stdout.indexOf(open);
      const end = start < 0 ? -1 : stdout.indexOf(close, start + open.length);
      if (start < 0 || end < 0) {
        done({ ok: false, code: code === 0 ? "no_marker" : "shell_failed" });
        return;
      }
      const path = stdout.slice(start + open.length, end);
      done(path === "" ? { ok: false, code: "empty" } : { ok: true, path });
    });
  });
}

/**
 * Merges the login shell's PATH into `env.PATH` (own entries first). Returns `{ok:true, added}`
 * or the failure code; `env` is untouched on failure.
 */
export async function applyLoginPath(
  env: NodeJS.ProcessEnv,
  options: Omit<LoginPathOptions, "env"> = {},
): Promise<{ ok: true; added: number } | { ok: false; code: string }> {
  const result = await resolveLoginPath({ ...options, env });
  if (!result.ok) return result;
  const before = env.PATH ?? "";
  const merged = mergePath(before, result.path);
  const count = (value: string): number => value.split(delimiter).filter(Boolean).length;
  env.PATH = merged;
  return { ok: true, added: count(merged) - count(mergePath(before, "")) };
}
