/**
 * Install preflight (story 1.6, criterion 2): read-only checks that must all pass before
 * anything changes. Each failure names its check.
 */
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { Meta } from "@agent-hub/contract";
import { readState } from "./atomic.ts";
import {
  type InstallConfig,
  InstallConfigError,
  type InstallContext,
  type InstallPaths,
  readInstallConfig,
} from "./context.ts";
import { type McpState, mcpGet } from "./mcp.ts";
import { settingsShapeProblem } from "./settings-block.ts";

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export interface PreflightResult {
  checks: Check[];
  ok: boolean;
  /** Set when the config check passed. */
  config: InstallConfig | null;
  /** `claude mcp get agent-hub` (E02 story 6); null when `claude` was not usable. */
  mcp: McpState | null;
}

function canBind(port: number): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(false));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () =>
      server.close(() => done(true)),
    );
  });
}

/** The parsed `GET /api/meta` of an agent-hub core on `apiPort`, or null. */
export async function fetchMeta(apiPort: number, timeoutMs = 1500): Promise<Meta | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${apiPort}/api/meta`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const parsed = Meta.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function runVersion(bin: string): Promise<string | null> {
  return new Promise((done) => {
    execFile(bin, ["--version"], { timeout: 5000 }, (error) => {
      if (!error) {
        done(null);
        return;
      }
      const code = (error as NodeJS.ErrnoException & { killed?: boolean }).killed
        ? "timed out after 5 s"
        : `failed (${String((error as NodeJS.ErrnoException).code ?? "error")})`;
      done(code);
    });
  });
}

function nodeMajor(version: string): number {
  const match = /^v?(\d+)\./.exec(version);
  return match ? Number(match[1]) : 0;
}

/** Whether `~/.local/bin/agent-hub` may be (re)placed: absent or a symlink, never a file. */
export function linkProblem(link: string): string | null {
  try {
    const stat = lstatSync(link);
    if (stat.isSymbolicLink()) return null;
    return `${link} exists and is not a symlink; move it away first`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function linkPointsTo(link: string, target: string): boolean {
  try {
    return (
      lstatSync(link).isSymbolicLink() &&
      resolve(dirname(link), readlinkSync(link)) === resolve(target)
    );
  } catch {
    return false;
  }
}

/** Whether the link targets the CLI launcher or its legacy sh predecessor (`bin/agent-hub`). */
export function linkPointsToCli(link: string, cliBin: string): boolean {
  return linkPointsTo(link, cliBin) || linkPointsTo(link, join(dirname(cliBin), "agent-hub"));
}

export async function preflight(
  ctx: InstallContext,
  paths: InstallPaths,
): Promise<PreflightResult> {
  const checks: Check[] = [];
  const add = (name: string, problem: string | null, okDetail: string) =>
    checks.push({ name, ok: problem === null, detail: problem ?? okDetail });

  const major = nodeMajor(ctx.nodeVersion);
  add("node", major >= 26 ? null : `Node ${ctx.nodeVersion} is below 26`, ctx.nodeVersion);

  let config: InstallConfig | null = null;
  try {
    config = readInstallConfig(ctx, paths);
    add("config", null, paths.config);
  } catch (error) {
    if (!(error instanceof InstallConfigError)) throw error;
    add("config", error.message, "");
  }

  let claudeUsable = false;
  if (config) {
    if (config.claudeBin === null) {
      add("claudeBin", "claude not found (~/.local/bin/claude or PATH); set claudeBin", "");
    } else {
      const failure = await runVersion(config.claudeBin);
      claudeUsable = failure === null;
      add(
        "claudeBin",
        failure === null ? null : `${config.claudeBin} --version ${failure}`,
        config.claudeBin,
      );
    }
  }

  // E02 story 6: the share server is built, and the name `agent-hub` is free or ours.
  add(
    "mcpShare",
    existsSync(ctx.mcpShareMain) ? null : `${ctx.mcpShareMain} is missing; run npm run build`,
    ctx.mcpShareMain,
  );
  let mcp: McpState | null = null;
  if (config?.claudeBin && claudeUsable) {
    mcp = await mcpGet(ctx, config.claudeBin);
    add(
      "mcpServer",
      mcp === "foreign"
        ? "another MCP server named agent-hub is registered (claude mcp get agent-hub); remove it first"
        : null,
      mcp === "ours" ? "agent-hub (this checkout)" : "agent-hub: not registered",
    );
  }

  add(
    "core",
    existsSync(ctx.coreMain) ? null : `${ctx.coreMain} is missing; run npm run build`,
    ctx.coreMain,
  );

  if (config) {
    const busy: number[] = [];
    for (const port of [config.apiPort, config.hookPort]) {
      if (port !== 0 && !(await canBind(port))) busy.push(port);
    }
    if (busy.length === 0) {
      add("ports", null, `${config.apiPort}, ${config.hookPort} free`);
    } else {
      const meta = await fetchMeta(config.apiPort);
      add(
        "ports",
        meta ? null : `port ${busy.join(", ")} is held by another program`,
        `held by the agent-hub core ${meta?.coreVersion ?? ""}`.trim(),
      );
    }
  }

  add("link", linkProblem(paths.link), paths.link);

  let settingsProblem: string | null = null;
  try {
    const state = readState(paths.settings);
    if (state.bytes === null && state.viaLink) {
      settingsProblem = `${paths.settings} is a dangling symlink`;
    } else if (state.bytes !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(state.bytes.toString("utf8"));
      } catch {
        parsed = undefined;
        settingsProblem = `${paths.settings} is not valid JSON`;
      }
      if (settingsProblem === null) settingsProblem = settingsShapeProblem(parsed);
    }
  } catch (error) {
    settingsProblem = `${paths.settings} cannot be read (${String((error as NodeJS.ErrnoException).code ?? "error")})`;
  }
  add("settings", settingsProblem, paths.settings);

  return { checks, ok: checks.every((check) => check.ok), config, mcp };
}
