/**
 * What Claude's setup reads beyond the CLI's context (FB-49 P10): the repo files it copies or
 * checks, the built share server, and the paths under the user's home. Defaults come from
 * `repoRoot`; tests override them through `setupInputs.claude`.
 */
import { accessSync, constants, existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { SetupCannotRunError, type SetupContext } from "@agent-hub/contract/provider/setup";
import { createPaths, isAbsoluteAnyOs } from "@agent-hub/platform/paths";
import type { McpEnv } from "./mcp.ts";

export interface ClaudeInputs {
  /** Shim source copied to `<stateDir>/bin/agent-hub-hook`. */
  shimSource: string;
  /** Node shim source copied to `<stateDir>/bin/agent-hub-hook.mjs` (win32 hook form). */
  nodeShimSource: string;
  /** `packages/hook-shim/events.json`. */
  eventsPath: string;
  /** Doctor's version baseline: `supported-versions.json`. */
  supportedVersionsPath: string;
  /** The installed Agent SDK's `package.json` (doctor's `sdk.version`). */
  sdkPackagePath: string;
  /** Recorded fixtures by Claude version: `<repo>/packages/core/fixtures/claude-<version>/…`. */
  fixturesDir: string;
  /** The built share server registered as the user-scope MCP server `agent-hub`. */
  mcpShareMain: string;
}

export function claudeInputs(ctx: SetupContext): ClaudeInputs {
  const root = ctx.repoRoot;
  const defaults: ClaudeInputs = {
    shimSource: join(root, "packages", "hook-shim", "agent-hub-hook"),
    nodeShimSource: join(root, "packages", "hook-shim", "agent-hub-hook.mjs"),
    eventsPath: join(root, "packages", "hook-shim", "events.json"),
    supportedVersionsPath: join(
      root,
      "packages",
      "provider-claude",
      "src",
      "supported-versions.json",
    ),
    sdkPackagePath: join(root, "node_modules", "@anthropic-ai", "claude-agent-sdk", "package.json"),
    fixturesDir: join(root, "packages", "core", "fixtures"),
    mcpShareMain: join(root, "packages", "mcp-share", "dist", "main.js"),
  };
  const merged: ClaudeInputs = { ...defaults };
  for (const key of Object.keys(defaults) as Array<keyof ClaudeInputs>) {
    const value = ctx.inputs[key];
    if (typeof value === "string") merged[key] = value;
  }
  return merged;
}

/** Where Claude's pieces live (all under the user's home or the hub's state dir). */
export interface ClaudePaths {
  claudeDir: string;
  settings: string;
  shim: string;
  nodeShim: string;
  hookToken: string;
}

export function claudePaths(ctx: SetupContext): ClaudePaths {
  const claudeDir = join(ctx.userHome, ".claude");
  return {
    claudeDir,
    settings: join(claudeDir, "settings.json"),
    shim: join(ctx.binDir, "agent-hub-hook"),
    nodeShim: join(ctx.binDir, "agent-hub-hook.mjs"),
    hookToken: join(ctx.stateDir, "hook.token"),
  };
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The first executable `name` in an absolute directory of `pathVar`, or null. */
export function findOnPath(name: string, pathVar: string | undefined): string | null {
  for (const dir of (pathVar ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

/** Path lookups with the Windows rules (`PATHEXT`, case-insensitive names, `.cmd` shims). */
function winPaths(ctx: SetupContext) {
  return createPaths({ platform: "win32", env: ctx.env, homedir: () => ctx.userHome });
}

/**
 * The `claude` binary: `claudeBin` of the provider options (or the legacy top-level key),
 * expanded and resolved on PATH, else `~/.local/bin/claude`, else `claude` on PATH. Null when
 * none was found. Throws `SetupCannotRunError` for an unusable `claudeBin` value.
 */
export function resolveClaudeBin(ctx: SetupContext): string | null {
  const configured = ctx.options.claudeBin ?? ctx.config.claudeBin;
  if (configured !== undefined) {
    if (typeof configured !== "string" || configured.length === 0) {
      throw new SetupCannotRunError("config.json claudeBin must be a non-empty string");
    }
    const expanded = createPaths({ env: {}, homedir: () => ctx.userHome }).expandHome(configured);
    if (ctx.platform === "win32") {
      // An absolute path stays as configured, but an npm `.cmd` shim is unwrapped to its exe.
      if (isAbsoluteAnyOs(expanded) && !/\.(cmd|bat)$/i.test(expanded)) return expanded;
      return winPaths(ctx).resolveProgram(expanded);
    }
    return isAbsolute(expanded) ? expanded : findOnPath(expanded, ctx.env.PATH);
  }
  if (ctx.platform === "win32") {
    const exe = join(ctx.userHome, ".local", "bin", "claude.exe");
    return existsSync(exe) ? exe : winPaths(ctx).resolveProgram("claude");
  }
  const local = join(ctx.userHome, ".local", "bin", "claude");
  return existsSync(local) ? local : findOnPath("claude", ctx.env.PATH);
}

/** The environment the `claude mcp` calls run in. */
export function mcpEnv(ctx: SetupContext): McpEnv {
  return { env: ctx.env, nodePath: ctx.nodePath, mcpShareMain: claudeInputs(ctx).mcpShareMain };
}
