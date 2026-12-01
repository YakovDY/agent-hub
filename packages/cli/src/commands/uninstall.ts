/**
 * `agent-hub uninstall [--yes] [--keep-data]` (story 1.6; R8; AD-28): bootout and delete the
 * plist, restore `settings.json` (byte-exact when the manifest's post-install hash still
 * matches, else only the `agent-hub` groups are removed), remove our link and the state dir.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { editAtomically, readState } from "../install/atomic.ts";
import { type InstallContext, type InstallPaths, installPaths } from "../install/context.ts";
import { bootout, serviceTarget } from "../install/launchd.ts";
import { type InstallManifest, readManifest, sha256 } from "../install/manifest.ts";
import { linkPointsTo } from "../install/preflight.ts";
import { formatSettings, hasBlock, isJsonObject, stripBlock } from "../install/settings-block.ts";
import { Exit, type Io } from "../io.ts";
import { confirm, removeEmptyDir } from "./install.ts";

export const UNINSTALL_USAGE = `Usage: agent-hub uninstall [--yes] [--keep-data]

  --yes        apply without asking
  --keep-data  keep hub.db and backup/ in the state dir
`;

interface UninstallFlags {
  yes: boolean;
  keepData: boolean;
}

function parseFlags(args: readonly string[]): UninstallFlags | string {
  const flags: UninstallFlags = { yes: false, keepData: false };
  for (const arg of args) {
    if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--keep-data") flags.keepData = true;
    else return arg;
  }
  return flags;
}

/** Files and dirs in the state dir that `--keep-data` keeps. */
function isKeptData(name: string): boolean {
  return name === "backup" || name === "hub.db" || name.startsWith("hub.db-");
}

/** Files only an agent-hub state dir holds (common names like `bin/` prove nothing). */
const HUB_FILES = ["install-manifest.json", join("bin", "agent-hub-hook"), "hook.token", "hub.db"];

/**
 * Why the state dir must not be removed, or null. Guards a mistaken `AGENT_HUB_HOME`: never
 * `/`, the user's home or one of its ancestors, and only a dir that holds an agent-hub file.
 */
function stateDirProblem(paths: InstallPaths): string | null {
  const rel = relative(paths.stateDir, paths.userHome);
  if (paths.stateDir === sep || rel === "" || !rel.startsWith("..")) {
    return "it is the home folder or above it";
  }
  if (!HUB_FILES.some((name) => existsSync(join(paths.stateDir, name)))) {
    return "it holds no agent-hub file";
  }
  return null;
}

/** True when the backup still holds the pre-install bytes and no agent-hub group. */
function backupRestorable(path: string, preSha256: string | null, shim: string): boolean {
  try {
    const bytes = readFileSync(path);
    if (sha256(bytes) !== preSha256) return false;
    return !hasBlock(JSON.parse(bytes.toString("utf8")), shim);
  } catch {
    return false; // unreadable: no exact restore
  }
}

/** True when an exact restore is possible for `current` bytes under `manifest`. */
function canRestoreExactly(
  manifest: InstallManifest | null,
  current: Buffer | null,
  viaLink: boolean,
  shim: string,
): manifest is InstallManifest {
  if (!manifest || current === null || sha256(current) !== manifest.postSha256) return false;
  if (manifest.settingsWasAbsent) return !viaLink;
  return (
    manifest.backupPath !== null && backupRestorable(manifest.backupPath, manifest.preSha256, shim)
  );
}

function planText(
  ctx: InstallContext,
  paths: InstallPaths,
  manifest: InstallManifest | null,
  keepData: boolean,
): string {
  const state = readState(paths.settings);
  const exact = canRestoreExactly(manifest, state.bytes, state.viaLink, paths.shim);
  const settingsLine =
    state.bytes === null
      ? "absent: nothing to restore"
      : exact
        ? manifest?.settingsWasAbsent
          ? "delete it (it was absent before install)"
          : `restore the pre-install bytes from ${manifest?.backupPath}`
        : "remove only the agent-hub hook groups";
  const stateProblem = existsSync(paths.stateDir) ? stateDirProblem(paths) : "absent";
  return [
    "agent-hub uninstall plan",
    "",
    `launchctl bootout ${serviceTarget(ctx)} (errors ignored)`,
    `LaunchAgent: ${paths.plist} (${existsSync(paths.plist) ? "delete" : "absent"})`,
    `Settings: ${paths.settings} (${settingsLine})`,
    `Link: ${paths.link} (${linkPointsTo(paths.link, ctx.cliBin) ? "remove" : "not ours or absent: leave"})`,
    `State dir: ${paths.stateDir} (${
      stateProblem !== null
        ? `leave: ${stateProblem}`
        : keepData
          ? "remove all but hub.db* and backup/"
          : "remove"
    })`,
    "",
  ].join("\n");
}

type SettingsOutcome = "absent" | "exact" | "deleted" | "semantic" | "no-block";

function restoreSettings(paths: InstallPaths, manifest: InstallManifest | null): SettingsOutcome {
  let outcome = "absent" as SettingsOutcome;
  editAtomically(paths.settings, (before) => {
    if (before.bytes === null) {
      outcome = "absent";
      return null;
    }
    if (canRestoreExactly(manifest, before.bytes, before.viaLink, paths.shim)) {
      if (manifest.settingsWasAbsent) {
        outcome = "deleted";
        return { delete: true };
      }
      outcome = "exact";
      return { write: readFileSync(manifest.backupPath as string) };
    }
    const parsed: unknown = JSON.parse(before.bytes.toString("utf8"));
    if (!isJsonObject(parsed)) throw new Error(`${paths.settings} must hold a JSON object`);
    const stripped = stripBlock(parsed, paths.shim, { dropEmptied: true });
    if (stripped.removed === 0) {
      outcome = "no-block";
      return null;
    }
    outcome = "semantic";
    return { write: formatSettings(stripped.settings) };
  });
  if (outcome === "deleted" && manifest?.claudeDirCreated) removeEmptyDir(dirname(paths.settings));
  return outcome;
}

function removeStateDir(paths: InstallPaths, keepData: boolean): void {
  if (!keepData) {
    rmSync(paths.stateDir, { recursive: true, force: true });
    return;
  }
  for (const name of readdirSync(paths.stateDir)) {
    if (!isKeptData(name)) rmSync(join(paths.stateDir, name), { recursive: true, force: true });
  }
}

export async function uninstallCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  const flags = parseFlags(args);
  if (typeof flags === "string") {
    io.err(`agent-hub uninstall: unknown option "${flags}".\n${UNINSTALL_USAGE}`);
    return Exit.usage;
  }
  const paths = installPaths(ctx);
  const manifest = readManifest(paths.manifest);

  try {
    io.out(planText(ctx, paths, manifest, flags.keepData));
  } catch (error) {
    io.err(`agent-hub uninstall: ${error instanceof Error ? error.message : String(error)}\n`);
    return Exit.error;
  }
  if (!(await confirm(io, flags.yes, "uninstall"))) return Exit.error;

  let step = "launchctl";
  try {
    // 1. Stop the core and delete the plist.
    await bootout(ctx);
    step = "LaunchAgent";
    rmSync(paths.plist, { force: true });

    // 2. Settings.
    step = "settings";
    const outcome = restoreSettings(paths, manifest);
    const messages: Record<SettingsOutcome, string> = {
      absent: "absent; nothing to restore",
      exact: "restored exactly (byte-identical to before install)",
      deleted: "deleted (it did not exist before install)",
      semantic: "agent-hub hook groups removed, other changes kept (restored semantically)",
      "no-block": "holds no agent-hub hook group; left unchanged",
    };
    io.out(`Settings: ${paths.settings} ${messages[outcome]}.\n`);

    // 3. Link.
    step = "link";
    if (linkPointsTo(paths.link, ctx.cliBin)) rmSync(paths.link, { force: true });

    // 4. State dir.
    step = "state dir";
    if (existsSync(paths.stateDir)) {
      const problem = stateDirProblem(paths);
      if (problem) io.err(`agent-hub uninstall: left ${paths.stateDir} in place: ${problem}.\n`);
      else removeStateDir(paths, flags.keepData);
    }
  } catch (error) {
    io.err(
      `agent-hub uninstall: failed at ${step}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return Exit.error;
  }
  io.out("agent-hub is uninstalled.\n");
  return Exit.ok;
}
