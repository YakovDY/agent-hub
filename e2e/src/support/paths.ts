/** agent-hub's own folders the e2e workspace may use (AD-36). */
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The agent-hub checkout (this file is `e2e/src/support/paths.ts`). */
export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, "");
/** Git-ignored working folders: `<repo>/sandbox`. Fixtures keep only rows under it (C15). */
export const SANDBOX_ROOT = join(REPO_ROOT, "sandbox");
/** Where harness sessions run: `<repo>/sandbox/e2e`. */
export const E2E_ROOT = join(SANDBOX_ROOT, "e2e");
export const CORE_MAIN = join(REPO_ROOT, "packages", "core", "src", "main.ts");
export const FIXTURES_ROOT = join(REPO_ROOT, "packages", "core", "fixtures");

/** The `claude` binary: `~/.local/bin/claude`, else `claude` on `PATH`. */
export function claudeBin(): string {
  const local = join(homedir(), ".local", "bin", "claude");
  return existsSync(local) ? local : "claude";
}

/**
 * The model every real `claude` session of the e2e suites uses (FB-35): haiku, the cheapest.
 * `AGENT_HUB_E2E_MODEL=<model>` overrides it for a whole run; a test that needs another model
 * passes `--model` itself (an explicit flag beats the environment variable).
 */
export function e2eModel(env: NodeJS.ProcessEnv = process.env): string {
  const chosen = env.AGENT_HUB_E2E_MODEL;
  return chosen !== undefined && chosen !== "" ? chosen : "haiku";
}

/**
 * `process.env` without the `CLAUDE*` variables a surrounding Claude Code session exports
 * (`CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`, …): a child `claude` that inherits them is not
 * registered in `claude agents --json`, and the hub never sees it as a session of its own.
 * It also sets `ANTHROPIC_MODEL` to `e2eModel()`, so every session the harness, the gate runner
 * or a dev core (which launches and continues agents with this environment) starts is cheap
 * unless a test passes `--model` or a model in the launch itself.
 */
export function cleanClaudeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean = Object.fromEntries(
    Object.entries(env).filter(([name]) => !name.startsWith("CLAUDE")),
  );
  return { ...clean, ANTHROPIC_MODEL: e2eModel(env) };
}

export function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/** Creates `<repo>/sandbox/e2e/<relative>` and returns its realpath. */
export function e2eDir(relative: string): string {
  const full = join(E2E_ROOT, relative);
  mkdirSync(full, { recursive: true });
  return assertUnderE2e(full);
}

/** The realpath of `cwd`, which must lie under `<repo>/sandbox/e2e/`; throws otherwise. */
export function assertUnderE2e(cwd: string): string {
  mkdirSync(E2E_ROOT, { recursive: true });
  const root = realpathSync(E2E_ROOT);
  const real = realpathSync(cwd);
  if (real === root || !isUnder(real, root)) {
    throw new Error("harness cwd must be a folder under <repo>/sandbox/e2e/");
  }
  return real;
}
