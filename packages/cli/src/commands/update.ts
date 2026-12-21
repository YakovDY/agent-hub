/**
 * `agent-hub update [--check] [--yes] [--from <folder>] [--to <version>]` (FB-64 D4): looks for a
 * newer release (a source address or folder; signed manifest first), downloads and unpacks it
 * beside the versions, shows the version, the notes and, when the settings that install writes
 * would change, the plan; asks once; starts the detached run and follows its record to the end.
 * A killed run is finished first. In a checkout it only says how a checkout is updated.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
import { readManifest } from "../install/manifest.ts";
import { readRawConfig } from "../install/providers.ts";
import { buildRunDeps, runWithEnv, versionCommand } from "../install/update-deps.ts";
import { Exit, type Io } from "../io.ts";
import { confirm } from "./install.ts";
import { outcomeText } from "./update-run.ts";

export const UPDATE_USAGE = `Usage: agent-hub update [--check] [--yes] [--from <folder>] [--to <version>]

  --check         only look for a newer version
  --yes           apply without asking (also the changed settings)
  --from <folder> use the release files in a folder (manifest.json, manifest.sig, archives)
  --to <version>  install this version; a lower one only with this option
`;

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
    await (parts.start ?? startUpdateRun)({ ...options, env: { ...process.env, ...ctx.env } });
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
    } else if (waited >= START_MS) {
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
  const flags = { check: false, yes: false, from: "", to: "" };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--check") flags.check = true;
    else if (arg === "--yes" || arg === "-y") flags.yes = true;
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
  const fetchOptions = { ...(parts.keys ? { keys: parts.keys } : {}), ...parts.fetch };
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

  // Download and unpack beside the versions.
  try {
    await fetchVersion(source, manifest, layout.installRoot, fetchOptions);
  } catch (error) {
    const code = error instanceof UpdateFetchError ? error.code : "unpack";
    io.err(
      `agent-hub update: the download failed (${code}): ${error instanceof Error ? error.message : String(error)}.\n`,
    );
    return Exit.error;
  }

  // Settings: the fingerprint of this bundle against the manifest's.
  const settingsChanged = bundleSettings(layout.root) !== manifest.settings;
  if (settingsChanged) {
    const command = versionCommand(layout, manifest.version);
    const plan = await runWithEnv(ctx, command.node, [command.cli, "install", "--dry-run"], 60_000);
    io.out(
      `The settings agent-hub writes outside its folder change in ${manifest.version}:\n${plan.ok ? plan.stdout : "(the plan could not be shown)\n"}`,
    );
  }
  if (!(await confirm(io, flags.yes, "update"))) return Exit.error;

  return startAndFollow(io, ctx, {
    runWith: manifest.version,
    installRoot: layout.installRoot,
    from: running,
    to: manifest.version,
    rollback: false,
    acceptSettings: settingsChanged,
  });
}

/** Another run is alive: follows its record without starting one. */
async function startAndFollowExisting(io: Io, ctx: InstallContext): Promise<Exit> {
  const paths = installPaths(ctx);
  const sleep =
    ctx.updateParts?.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  for (let waited = 0; waited < FOLLOW_MS; waited += 500) {
    const file = readUpdateFile(paths.stateDir);
    if (file.run === null) {
      if (file.last !== null) io.out(`${resultText(file.last)}\n`);
      return file.last?.result === "ok" ? Exit.ok : Exit.error;
    }
    await sleep(500);
  }
  return Exit.error;
}

/** The settings fingerprint a bundle carries in its `bundle.json`, or null. */
function bundleSettings(root: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(root, "bundle.json"), "utf8")) as {
      settings?: unknown;
    };
    return typeof raw.settings === "string" ? raw.settings : null;
  } catch {
    return null;
  }
}
