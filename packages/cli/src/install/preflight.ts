/**
 * Install preflight (story 1.6, criterion 2): read-only checks that must all pass before
 * anything changes. Each failure names its check. The connected plugins' own checks come from
 * their setup modules (FB-49 P10).
 */
import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { Meta } from "@agent-hub/contract";
import type { SetupContext } from "@agent-hub/contract/provider/setup";
import {
  type InstallConfig,
  InstallConfigError,
  type InstallContext,
  type InstallPaths,
  readInstallConfig,
} from "./context.ts";
import type { LoadedSetup, SetupFailure } from "./providers.ts";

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
  /** What each setup's preflight found, by index of `SetupRun`s (empty until the config passed). */
  states: unknown[];
}

/** One connected plugin's setup with the context it runs in. */
export interface SetupRun {
  loaded: LoadedSetup;
  context: SetupContext;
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
  runs: readonly SetupRun[],
  failures: readonly SetupFailure[],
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

  const states: unknown[] = [];
  if (config) {
    // Each plugin's own checks (its agent CLI, servers, files it edits).
    for (const run of runs) {
      const result = await run.loaded.setup.preflight(run.context);
      for (const check of result.checks) checks.push(check);
      states.push(result.state);
    }
    for (const failure of failures) add("providers", failure.message, "");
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

  return { checks, ok: checks.every((check) => check.ok), config, states };
}
