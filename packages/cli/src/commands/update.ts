/**
 * `agent-hub update [--check] [--yes] [--from <folder>] [--to <version>]` (FB-64 D4): looks for a
 * newer release (a source address or folder; signed manifest first), downloads and unpacks it
 * beside the versions, shows the version, the notes and, when the settings that install writes
 * would change, the plan; asks once; starts the detached run and follows its record to the end.
 * A killed run is finished first. In a checkout it only says how a checkout is updated.
 */
import { npmWayOut } from "@agent-hub/platform/npm-package";
import { compareVersions } from "@agent-hub/platform/release-manifest";
import {
  DEFAULT_UPDATE_SOURCE,
  fetchManifest,
  fetchVersion,
  UpdateFetchError,
} from "@agent-hub/platform/update-fetch";
import { readUpdateFile, type UpdateResult } from "@agent-hub/platform/update-file";
import { resumeRun, type StartRunOptions, startUpdateRun } from "@agent-hub/platform/update-run";
import { type InstallContext, installPaths } from "../install/context.ts";
import { installedSettings, readManifest } from "../install/manifest.ts";
import { readRawConfig } from "../install/providers.ts";
import { fetchLine, sdkFetchOptions } from "../install/sdk.ts";
import {
  buildRunDeps,
  runWithEnv,
  versionCommand,
  withInstalledOffset,
} from "../install/update-deps.ts";
import { Exit, type Io } from "../io.ts";
import { confirm } from "./install.ts";
import { blockedText, outcomeText } from "./update-run.ts";

export const UPDATE_USAGE = `Usage: agent-hub update [--check] [--yes] [--accept-settings] [--from <folder>] [--to <version>]

  --check            only look for a newer version
  --yes              answer the question about the update itself
  --accept-settings  also accept a change of the hook and Claude Code settings entries
                     (always asked separately; --yes does not answer it)
  --from <folder>    use the release files in a folder (manifest.json, manifest.sig, archives);
                     the Agent SDK still comes from npm unless its .tgz is there
  --to <version>     install this version; a lower one only with this option
`;

/**
 * Open approvals and questions are held by the core, which the run restarts. The core has no
 * admin answer that says how many are held right now (its status counts devices, projects,
 * sessions and sockets only), so a terminal is told plainly before the question and nothing is
 * read behind the user's back.
 */
export const RESTART_WARNING =
  "The core restarts during this: approvals and questions that are open at this moment are cancelled. The agents themselves keep running.\n";

/**
 * The separate question about a change of hooks or settings (FB-64 decision 6): the plan of the
 * target version's `install --dry-run` is shown, and it is accepted with the user's own answer
 * or with `--accept-settings`, never with `--yes` alone. No plan text, nothing to accept.
 */
export async function settingsDecision(
  io: Io,
  ctx: InstallContext,
  options: {
    command: "update" | "rollback";
    version: string;
    /** The fingerprint the target version carries, or null (not recorded). */
    target: string | null;
    yes: boolean;
    accept: boolean;
  },
): Promise<{ accept: boolean } | { stop: Exit }> {
  const layout = ctx.layout;
  if (layout.kind !== "bundle") return { accept: false };
  const installed = installedSettings(readManifest(installPaths(ctx).manifest));
  if (options.target !== null && installed !== null && options.target === installed) {
    return { accept: false };
  }
  const { command } = options;
  const version = versionCommand(layout, options.version);
  const plan = await (ctx.updateParts?.plan
    ? ctx.updateParts.plan(options.version)
    : runWithEnv(
        withInstalledOffset(ctx),
        version.node,
        [version.cli, "install", "--dry-run"],
        120_000,
      ));
  if (!plan.ok || plan.stdout.trim() === "") {
    const why = plan.stderr.split("\n")[0] ?? "";
    io.err(
      `agent-hub ${command}: the hook and settings entries change in ${options.version}, but their plan cannot be shown${why === "" ? "" : ` (${why})`}, so the change cannot be accepted. Nothing changed.\n`,
    );
    return { stop: Exit.error };
  }
  io.out(
    `The hook and Claude Code settings entries that agent-hub writes outside its folder change in ${options.version}:\n${plan.stdout}`,
  );
  if (options.accept) return { accept: true };
  // `--yes` answers the question about the update itself only; this one is asked in a terminal
  // even then, and without a terminal it needs `--accept-settings`.
  if (!io.isTty) {
    io.err(
      `agent-hub ${command}: --yes answers only the question about the ${command} itself. A change of settings is asked separately: run it in a terminal, or add --accept-settings. Nothing changed.\n`,
    );
    return { stop: Exit.error };
  }
  const answer = (await io.ask("Apply this change of settings? [y/N] ")).trim().toLowerCase();
  if (answer === "y" || answer === "yes") return { accept: true };
  io.err(`agent-hub ${command}: settings not accepted. Nothing changed.\n`);
  return { stop: Exit.error };
}

const FOLLOW_MS = 10 * 60_000;
const START_MS = 20_000;

/** The sentence for the end of a run, from the record. */
export function resultText(last: UpdateResult): string {
  return outcomeText({
    status: last.result,
    reason: last.reason,
    result: last,
  });
}

/** Starts a run and prints its steps until the record shows the end; returns the exit code. */
export async function startAndFollow(
  io: Io,
  ctx: InstallContext,
  options: StartRunOptions,
): Promise<Exit> {
  const parts = ctx.updateParts ?? {};
  const paths = installPaths(ctx);
  const sleep = parts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const began = Date.now();
  const previousEnd = readUpdateFile(paths.stateDir).last?.at ?? null;
  try {
    await (parts.start ?? startUpdateRun)({
      ...options,
      env: { ...process.env, ...withInstalledOffset(ctx).env },
    });
  } catch (error) {
    io.err(
      `agent-hub update: the run could not be started (${error instanceof Error ? error.message : String(error)}).\n`,
    );
    return Exit.error;
  }
  let shown = "";
  let waited = 0;
  while (Date.now() - began < FOLLOW_MS) {
    const file = readUpdateFile(paths.stateDir);
    if (file.run !== null) {
      if (file.run.step !== shown) {
        shown = file.run.step;
        io.out(`Step: ${shown}\n`);
      }
    } else if (file.last !== null && file.last.at !== previousEnd) {
      io.out(`${resultText(file.last)}\n`);
      return file.last.result === "ok" ? Exit.ok : Exit.error;
    } else if (shown === "" && waited >= START_MS) {
      // Only when no step was ever seen: a record that cannot be read for a moment is not this.
      io.err("agent-hub update: the run did not start; read logs/update-run.log.\n");
      return Exit.error;
    }
    waited += 250;
    await sleep(250);
  }
  io.err("agent-hub update: the run is still going; run agent-hub update again to follow it.\n");
  return Exit.error;
}

export async function updateCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  const flags = { check: false, yes: false, acceptSettings: false, from: "", to: "" };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--check") flags.check = true;
    else if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--accept-settings") flags.acceptSettings = true;
    else if ((arg === "--from" || arg === "--to") && args[i + 1] !== undefined) {
      flags[arg === "--from" ? "from" : "to"] = args[i + 1] ?? "";
      i += 1;
    } else {
      io.err(`agent-hub update: unknown option "${arg}".\n${UPDATE_USAGE}`);
      return Exit.usage;
    }
  }
  const layout = ctx.layout;
  if (layout.kind !== "bundle") {
    io.err(
      "agent-hub update: this is a checkout; a checkout is updated with git and a build (git pull, npm ci, npm run build, agent-hub restart).\n",
    );
    return Exit.error;
  }
  const paths = installPaths(ctx);
  if (readManifest(paths.manifest) === null) {
    io.err("agent-hub update: agent-hub is not installed in this home; run agent-hub setup.\n");
    return Exit.error;
  }
  const parts = ctx.updateParts ?? {};

  // A run that was killed on the way is finished first.
  if (readUpdateFile(paths.stateDir).run !== null) {
    io.out("An earlier update did not finish; finishing it first.\n");
    const outcome = await resumeRun(await buildRunDeps(ctx));
    io.out(`${outcomeText(outcome)}\n`);
    if (outcome.status !== "busy") return outcome.status === "ok" ? Exit.ok : Exit.error;
    return startAndFollowExisting(io, ctx);
  }

  // Look for a release.
  const config = readRawConfig(paths);
  const configured = (config.updates as { source?: unknown } | undefined)?.source;
  const source =
    flags.from !== ""
      ? flags.from
      : typeof configured === "string" && configured !== ""
        ? configured
        : DEFAULT_UPDATE_SOURCE;
  const fetchOptions = {
    ...(parts.keys ? { keys: parts.keys } : {}),
    ...sdkFetchOptions(ctx, paths),
    onNpmFetch: fetchLine(io),
  };
  let manifest: Awaited<ReturnType<typeof fetchManifest>>["manifest"];
  try {
    manifest = (await fetchManifest(source, fetchOptions)).manifest;
  } catch (error) {
    const code = error instanceof UpdateFetchError ? error.code : "network";
    io.err(
      `agent-hub update: cannot check for updates (${code}): ${error instanceof Error ? error.message : String(error)}. This is not "up to date".\n`,
    );
    return Exit.error;
  }
  const running = layout.version;
  if (flags.to !== "" && manifest.version !== flags.to) {
    io.err(`agent-hub update: the source holds version ${manifest.version}, not ${flags.to}.\n`);
    return Exit.error;
  }
  const order = compareVersions(manifest.version, running);
  if (order === 0 || (order < 0 && flags.to === "")) {
    io.out(
      order === 0
        ? `agent-hub ${running} is up to date.\n`
        : `The source holds version ${manifest.version}, older than the running ${running}; use --to ${manifest.version} to install it anyway.\n`,
    );
    return Exit.ok;
  }
  io.out(
    `Version ${manifest.version} is available (running ${running}), released ${manifest.createdAt}.\n`,
  );
  if (manifest.notes !== undefined) io.out(`Notes: ${manifest.notes}\n`);
  if (order < 0) {
    io.out(
      `Warning: ${manifest.version} is older than the running ${running}. The database may be newer than it understands; the run checks a copy first and returns by itself when it does not work.\n`,
    );
  }
  if (flags.check) return Exit.ok;

  // First question: the update itself.
  if (io.isTty) io.out(RESTART_WARNING);
  if (!(await confirm(io, flags.yes, "update"))) return Exit.error;

  // Download and unpack beside the versions.
  try {
    await fetchVersion(source, manifest, layout.installRoot, fetchOptions);
  } catch (error) {
    const code = error instanceof UpdateFetchError ? error.code : "unpack";
    io.err(
      `agent-hub update: the download failed (${code}): ${error instanceof Error ? error.message : String(error)}.\n`,
    );
    const again = `agent-hub update${flags.from === "" ? "" : ` --from ${flags.from}`}`;
    io.err(npmWayOut(error, again));
    if (code.startsWith("npm_")) io.err(`agent-hub ${running} keeps running.\n`);
    return Exit.error;
  }

  // Second question, only when the settings the install writes change: after its plan.
  const settings = await settingsDecision(io, ctx, {
    command: "update",
    version: manifest.version,
    target: manifest.settings,
    yes: flags.yes,
    accept: flags.acceptSettings,
  });
  if ("stop" in settings) return settings.stop;

  return startAndFollow(io, ctx, {
    runWith: manifest.version,
    installRoot: layout.installRoot,
    from: running,
    to: manifest.version,
    rollback: false,
    acceptSettings: settings.accept,
  });
}

/** Another run is alive: follows its record without starting one. */
async function startAndFollowExisting(io: Io, ctx: InstallContext): Promise<Exit> {
  const paths = installPaths(ctx);
  const sleep =
    ctx.updateParts?.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  for (let waited = 0; waited < FOLLOW_MS; waited += 500) {
    const file = readUpdateFile(paths.stateDir);
    if (file.run?.blocked !== undefined) {
      io.out(`${blockedText(file.run.blocked)}\n`);
      return Exit.error;
    }
    if (file.run === null) {
      if (file.last !== null) io.out(`${resultText(file.last)}\n`);
      return file.last?.result === "ok" ? Exit.ok : Exit.error;
    }
    await sleep(500);
  }
  return Exit.error;
}
