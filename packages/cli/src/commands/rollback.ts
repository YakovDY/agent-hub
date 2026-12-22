/**
 * `agent-hub rollback [--yes] [--accept-settings]` (FB-64 D4): back to the previous version. When the schema of the
 * database copy made at that update differs from the live one, the copy comes back and what was
 * written since is lost: this says so before the question.
 */

import { join } from "node:path";
import { listVersions, readCurrent, VERSIONS_NAME } from "@agent-hub/platform/layout";
import { readUpdateFile } from "@agent-hub/platform/update-file";
import { readStoreSchema } from "@agent-hub/platform/update-store";
import { type InstallContext, installPaths } from "../install/context.ts";
import { readBundleSettings, readManifest } from "../install/manifest.ts";
import { Exit, type Io } from "../io.ts";
import { confirm } from "./install.ts";
import { RESTART_WARNING, settingsDecision, startAndFollow } from "./update.ts";

export const ROLLBACK_USAGE = "Usage: agent-hub rollback [--yes] [--accept-settings]\n";

export async function rollbackCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  if (args.some((arg) => arg !== "--yes" && arg !== "-y" && arg !== "--accept-settings")) {
    io.err(`agent-hub rollback: takes only --yes and --accept-settings.\n${ROLLBACK_USAGE}`);
    return Exit.usage;
  }
  const yes = args.includes("--yes") || args.includes("-y");
  const layout = ctx.layout;
  if (layout.kind !== "bundle") {
    io.err("agent-hub rollback: a checkout goes back with git.\n");
    return Exit.error;
  }
  const paths = installPaths(ctx);
  if (readManifest(paths.manifest) === null) {
    io.err("agent-hub rollback: agent-hub is not installed in this home.\n");
    return Exit.error;
  }
  const file = readUpdateFile(paths.stateDir);
  if (file.run !== null) {
    io.err(
      "agent-hub rollback: an update is running or did not finish; run agent-hub update first.\n",
    );
    return Exit.error;
  }
  const running = readCurrent(layout.installRoot)?.version ?? layout.version;
  const known = listVersions(layout.installRoot);
  const candidate =
    file.last?.result === "ok" && file.last.to === running
      ? file.last.from
      : file.backups[0]?.version;
  if (candidate === undefined || candidate === running || !known.includes(candidate)) {
    io.err("agent-hub rollback: there is no previous version to go back to.\n");
    return Exit.error;
  }
  io.out(`Going back from ${running} to ${candidate}.\n`);
  const copy = file.backups.find((entry) => entry.version === candidate);
  const live = readStoreSchema(join(paths.stateDir, "hub.db"));
  if (copy !== undefined && live !== copy.schema) {
    if (live === null) {
      io.out(
        "Today's database cannot be read, so devices you removed or limited since then cannot be kept out: check the device list after going back.\n",
      );
    }
    io.out(
      `The database changed its schema since (${copy.schema} then, ${live ?? "unknown"} now): the copy made ${copy.at} comes back, and everything written since is lost. A copy of today's database is kept in backup/.\n`,
    );
  }
  if (io.isTty) io.out(RESTART_WARNING);
  if (!(await confirm(io, yes, "rollback"))) return Exit.error;
  const settings = await settingsDecision(io, ctx, {
    command: "rollback",
    version: candidate,
    target: readBundleSettings(join(layout.installRoot, VERSIONS_NAME, candidate)),
    yes,
    accept: args.includes("--accept-settings"),
  });
  if ("stop" in settings) return settings.stop;
  return startAndFollow(io, ctx, {
    runWith: running,
    installRoot: layout.installRoot,
    from: running,
    to: candidate,
    rollback: true,
    acceptSettings: settings.accept,
  });
}
