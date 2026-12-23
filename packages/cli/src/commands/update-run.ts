/**
 * `agent-hub update-run --from <v> --to <v> [--rollback] [--accept-settings] | --resume` (FB-64
 * D4; not in the help text): the run of an update or a rollback, started detached by the core or
 * by `agent-hub update` with the new version's own node. The engine is
 * `@agent-hub/platform/update-run`; this file fills it with the real parts.
 */
import { parseVersion } from "@agent-hub/platform/release-manifest";
import { readUpdateFile, type UpdateResult } from "@agent-hub/platform/update-file";
import {
  type RunOptions,
  type RunOutcome,
  resumeRun,
  runUpdate,
} from "@agent-hub/platform/update-run";
import { type InstallContext, installPaths } from "../install/context.ts";
import { buildRunDeps } from "../install/update-deps.ts";
import { Exit, type Io } from "../io.ts";

export const UPDATE_RUN_USAGE =
  "Usage: agent-hub update-run --from <version> --to <version> [--rollback] [--accept-settings] | --resume\n";

/** FB-112: an unfinished run that waits, because finishing it now would leave no hub running. */
export function blockedText(why: string): string {
  return `An earlier update is not finished (service_unavailable): finishing it would stop the running agent-hub, which could not be started again, so nothing was stopped. ${why} Then run agent-hub update again.`;
}

/** What a finished run says, in plain words. */
export function outcomeText(outcome: RunOutcome): string {
  if (outcome.status === "busy") return "Another update is running (update_busy).";
  if (outcome.status === "none") return "No update is waiting to be finished.";
  if (outcome.status === "blocked") return blockedText(outcome.why);
  if (outcome.status === "refused") {
    return "An earlier update was interrupted and its record is still there (interrupted); run agent-hub update, which finishes it first.";
  }
  const { from, to, kind } = outcome.result;
  const what = kind === "rollback" ? "Went back" : "Updated";
  if (outcome.status === "ok") return `${what} agent-hub from ${from} to ${to}.`;
  if (outcome.status === "rolled_back") {
    return `Version ${to} did not work (${outcome.reason}); agent-hub ${from} runs again.${settingsNote(outcome.result)}`;
  }
  if (outcome.reason === "service_unavailable") {
    const not = kind === "rollback" ? `Going back to ${to}` : `The update to ${to}`;
    return `${not} was not done (service_unavailable): this computer could not start agent-hub again after stopping it, so agent-hub ${from} was not stopped and keeps running. agent-hub doctor says what is wrong. A service that is not registered: run agent-hub install; a disabled one: enable it; WSL without Windows programs: run wsl --shutdown in PowerShell, open the distro again and run agent-hub restart. Then try again. The details are in logs/update-run.log.`;
  }
  return outcome.reason === "return"
    ? `The update to ${to} failed and agent-hub ${from} did not come back by itself (return). Point current at versions/${from}, restore backup/hub-update-${from}-to-${to}.db if the schema differs, and run agent-hub restart; the log is logs/update-run.log.${settingsNote(outcome.result)}`
    : `The update to ${to} was not done (${outcome.reason}); agent-hub ${from} keeps running.`;
}

/** What is left for the user when the way back could not restore the older settings. */
function settingsNote(result: UpdateResult): string {
  return result.settings?.failed
    ? ` The hook and settings entries of ${result.from} could not be put back: run ${result.settings.run} by hand.`
    : "";
}

export async function updateRunCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  const flags = { from: "", to: "", rollback: false, acceptSettings: false, resume: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--from" || arg === "--to") {
      const value = args[i + 1] ?? "";
      i += 1;
      if (parseVersion(value) === null) {
        io.err(`agent-hub update-run: "${value}" is not a version.\n${UPDATE_RUN_USAGE}`);
        return Exit.usage;
      }
      flags[arg === "--from" ? "from" : "to"] = value;
    } else if (arg === "--rollback") flags.rollback = true;
    else if (arg === "--accept-settings") flags.acceptSettings = true;
    else if (arg === "--resume") flags.resume = true;
    else {
      io.err(`agent-hub update-run: unknown option "${arg}".\n${UPDATE_RUN_USAGE}`);
      return Exit.usage;
    }
  }
  if (ctx.layout.kind !== "bundle") {
    io.err("agent-hub update-run: a checkout is updated with git and a build.\n");
    return Exit.error;
  }
  if (!flags.resume && (flags.from === "" || flags.to === "")) {
    io.err(UPDATE_RUN_USAGE);
    return Exit.usage;
  }
  const deps = await buildRunDeps(ctx);
  let outcome: RunOutcome;
  if (flags.resume) outcome = await resumeRun(deps);
  else {
    const options: RunOptions = {
      kind: flags.rollback ? "rollback" : "update",
      from: flags.from,
      to: flags.to,
      acceptSettings: flags.acceptSettings,
    };
    if (flags.rollback) {
      const copy = readUpdateFile(installPaths(ctx).stateDir).backups.find(
        (entry) => entry.version === flags.to,
      );
      if (copy !== undefined) options.restoreBackup = { path: copy.path, schema: copy.schema };
    }
    outcome = await runUpdate(deps, options);
  }
  if (
    io.isTty ||
    outcome.status === "busy" ||
    outcome.status === "refused" ||
    outcome.status === "blocked"
  )
    io.out(`${outcomeText(outcome)}\n`);
  return outcome.status === "ok" || outcome.status === "none" ? Exit.ok : Exit.error;
}
