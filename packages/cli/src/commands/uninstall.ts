/**
 * `agent-hub uninstall [--yes] [--keep-data] [--stop-hosts]` (story 1.6; R8; AD-28): bootout
 * and delete the plist, restore `settings.json` (byte-exact when the manifest's post-install
 * hash still matches, else only the `agent-hub` groups are removed), remove our link and the
 * state dir.
 *
 * Live hub agents (E02 AD-47, story 3): the plan and the output list every live session host
 * (session id, pid, project root). Without `--stop-hosts` they keep running and the state
 * dir keeps `hosts/`, `host.token` and `logs/` for them; with it each gets
 * `stop {interrupt: true}` and SIGTERM after 10 s if still alive, then the normal removal.
 *
 * E02 story 6 (AD-47): `claude mcp remove --scope user agent-hub` runs only when the manifest
 * says install added the server (a failure is printed and uninstall goes on); the share tool's
 * allow rule goes with the byte-exact restore, or is stripped semantically only when install
 * added it.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { editAtomically, readState } from "../install/atomic.ts";
import { type InstallContext, type InstallPaths, installPaths } from "../install/context.ts";
import { type HostEntry, listHosts, type StopOutcome, stopHost } from "../install/hosts.ts";
import { bootout, serviceTarget } from "../install/launchd.ts";
import { type InstallManifest, readManifest, sha256 } from "../install/manifest.ts";
import { mcpRemove, SHARE_ALLOW_RULE } from "../install/mcp.ts";
import { linkPointsToCli } from "../install/preflight.ts";
import {
  formatSettings,
  hasBlock,
  isJsonObject,
  stripAllowRule,
  stripBlock,
} from "../install/settings-block.ts";
import { Exit, type Io } from "../io.ts";
import { confirm, removeEmptyDir } from "./install.ts";

export const UNINSTALL_USAGE = `Usage: agent-hub uninstall [--yes] [--keep-data] [--stop-hosts]

  --yes         apply without asking
  --keep-data   keep hub.db and backup/ in the state dir
  --stop-hosts  stop the running hub agents (stop, then SIGTERM after 10 s); without it they
                keep running and hosts/, host.token and logs/ stay in the state dir
`;

interface UninstallFlags {
  yes: boolean;
  keepData: boolean;
  stopHosts: boolean;
}

function parseFlags(args: readonly string[]): UninstallFlags | string {
  const flags: UninstallFlags = { yes: false, keepData: false, stopHosts: false };
  for (const arg of args) {
    if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--keep-data") flags.keepData = true;
    else if (arg === "--stop-hosts") flags.stopHosts = true;
    else return arg;
  }
  return flags;
}

/** Files and dirs in the state dir that `--keep-data` keeps. */
function isKeptData(name: string): boolean {
  return name === "backup" || name === "hub.db" || name.startsWith("hub.db-");
}

/** Files and dirs running hub agents need (kept while any still runs). */
function isHostFile(name: string): boolean {
  return name === "hosts" || name === "host.token" || name === "logs";
}

/** One host as printed: session id, pid and project root (or why it could not be read). */
function hostLine(host: HostEntry): string {
  if (host.unreachable === null) return `${host.sessionId} pid ${host.pid} ${host.projectRoot}`;
  if (host.unreachable === "busy") {
    return `${host.sessionId} (busy: another connection holds it)`;
  }
  return `${host.sessionId} (unreachable: ${host.unreachable})`;
}
/** Files only an agent-hub state dir holds (common names like `bin/` prove nothing). */
const HUB_FILES = [
  "install-manifest.json",
  join("bin", "agent-hub-hook"),
  join("bin", "agent-hub-hook.mjs"),
  "hook.token",
  "hub.db",
  // What an uninstall that left hub agents running keeps (with `hosts/` and `logs/`).
  "host.token",
];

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

function hostsPlan(hosts: readonly HostEntry[], flags: UninstallFlags): string[] {
  if (hosts.length === 0) return ["Hub agents: none running"];
  return [
    flags.stopHosts
      ? `Hub agents: ${hosts.length} running; stop each (stop with interrupt, SIGTERM after 10 s)`
      : `Hub agents: ${hosts.length} running; leave them running (--stop-hosts stops them)`,
    ...hosts.map((host) => `  ${hostLine(host)}`),
  ];
}

function planText(
  ctx: InstallContext,
  paths: InstallPaths,
  manifest: InstallManifest | null,
  flags: UninstallFlags,
  hosts: readonly HostEntry[],
): string {
  const { keepData } = flags;
  const keepHosts = hosts.length > 0 && !flags.stopHosts;
  const state = readState(paths.settings);
  const ruleAdded = manifest?.allowRuleAdded === true;
  const exact = canRestoreExactly(manifest, state.bytes, state.viaLink, paths.shim);
  const settingsLine =
    state.bytes === null
      ? "absent: nothing to restore"
      : exact
        ? manifest?.settingsWasAbsent
          ? "delete it (it was absent before install)"
          : `restore the pre-install bytes from ${manifest?.backupPath}`
        : ruleAdded
          ? `remove only the agent-hub hook groups and the ${SHARE_ALLOW_RULE} allow rule`
          : "remove only the agent-hub hook groups";
  const stateProblem = existsSync(paths.stateDir) ? stateDirProblem(paths) : "absent";
  return [
    "agent-hub uninstall plan",
    "",
    `launchctl bootout ${serviceTarget(ctx)} (errors ignored)`,
    `LaunchAgent: ${paths.plist} (${existsSync(paths.plist) ? "delete" : "absent"})`,
    `Settings: ${paths.settings} (${settingsLine})`,
    `MCP server: ${
      manifest?.mcpServerAdded
        ? `claude mcp remove --scope user agent-hub (with ${manifest.claudeBin ?? "claude"})`
        : "not added by install: leave"
    }`,
    `Link: ${paths.link} (${linkPointsToCli(paths.link, ctx.cliBin) ? "remove" : "not ours or absent: leave"})`,
    ...hostsPlan(hosts, flags),
    `State dir: ${paths.stateDir} (${
      stateProblem !== null
        ? `leave: ${stateProblem}`
        : keepData || keepHosts
          ? `remove all but ${[
              ...(keepData ? ["hub.db*", "backup/"] : []),
              ...(keepHosts ? ["hosts/", "host.token", "logs/"] : []),
            ].join(", ")}`
          : "remove"
    })`,
    "",
  ].join("\n");
}

type SettingsOutcome = "absent" | "exact" | "deleted" | "semantic" | "no-block";

function restoreSettings(paths: InstallPaths, manifest: InstallManifest | null): SettingsOutcome {
  let outcome = "absent" as SettingsOutcome;
  const ruleAdded = manifest?.allowRuleAdded === true;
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
    // The allow rule goes only when install added it (a rule the user had stays).
    const rule = ruleAdded
      ? stripAllowRule(stripped.settings, SHARE_ALLOW_RULE)
      : { settings: stripped.settings, removed: false };
    if (stripped.removed === 0 && !rule.removed) {
      outcome = "no-block";
      return null;
    }
    outcome = "semantic";
    return { write: formatSettings(rule.settings) };
  });
  if (outcome === "deleted" && manifest?.claudeDirCreated) removeEmptyDir(dirname(paths.settings));
  return outcome;
}

function removeStateDir(paths: InstallPaths, keepData: boolean, keepHosts: boolean): void {
  if (!keepData && !keepHosts) {
    rmSync(paths.stateDir, { recursive: true, force: true });
    return;
  }
  for (const name of readdirSync(paths.stateDir)) {
    if (keepData && isKeptData(name)) continue;
    if (keepHosts && isHostFile(name)) continue;
    rmSync(join(paths.stateDir, name), { recursive: true, force: true });
  }
}

const STOP_WORDS: Record<StopOutcome, string> = {
  stopped: "stopped",
  terminated: "terminated (SIGTERM after the stop timed out)",
  still_running: "still running after SIGTERM",
  unreachable: "unreachable: not stopped",
};

/**
 * Lists the live hosts again (the core is stopped now, so `busy` clears) and stops them when
 * asked. Returns how many still run afterwards.
 */
async function handleHosts(
  io: Io,
  ctx: InstallContext,
  paths: InstallPaths,
  stop: boolean,
): Promise<number> {
  const hosts = await listHosts(paths.hostsDir, paths.hostToken);
  if (hosts.length === 0) return 0;
  if (!stop) {
    const lines = hosts.map((host) => `  ${hostLine(host)}\n`).join("");
    io.out(`Hub agents left running (${hosts.length}; --stop-hosts stops them):\n${lines}`);
    return hosts.length;
  }
  const outcomes = await Promise.all(
    hosts.map(
      async (host): Promise<StopOutcome> =>
        host.unreachable === null
          ? stopHost(paths.hostsDir, paths.hostToken, host, ctx.hostStopGraceMs)
          : "unreachable",
    ),
  );
  const lines = hosts
    .map((host, i) => `  ${hostLine(host)}: ${STOP_WORDS[outcomes[i] ?? "unreachable"]}\n`)
    .join("");
  io.out(`Hub agents:\n${lines}`);
  return outcomes.filter((outcome) => outcome === "still_running" || outcome === "unreachable")
    .length;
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
    // No busy retry here: while the core runs it holds every host's one connection.
    const hosts = await listHosts(paths.hostsDir, paths.hostToken, 0);
    io.out(planText(ctx, paths, manifest, flags, hosts));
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
      semantic: "agent-hub entries removed, other changes kept (restored semantically)",
      "no-block": "holds no agent-hub hook group; left unchanged",
    };
    io.out(`Settings: ${paths.settings} ${messages[outcome]}.\n`);

    // 2b. The user-scope MCP server, only when install added it; a failure does not stop us.
    step = "MCP server";
    if (manifest?.mcpServerAdded) {
      const removed = await mcpRemove(ctx, manifest.claudeBin ?? "claude");
      if (removed.ok) io.out("MCP server: agent-hub removed (user scope).\n");
      else {
        io.err(
          `agent-hub uninstall: claude mcp remove --scope user agent-hub exited ${removed.code}` +
            `${removed.stderr ? `: ${removed.stderr}` : ""}; remove it by hand.\n`,
        );
      }
    }

    // 3. Link.
    step = "link";
    if (linkPointsToCli(paths.link, ctx.cliBin)) rmSync(paths.link, { force: true });

    // 4. Hub agents (the core is stopped: list them, and stop them with --stop-hosts).
    step = "hosts";
    const running = await handleHosts(io, ctx, paths, flags.stopHosts);

    // 5. State dir (what running hosts need stays).
    step = "state dir";
    if (existsSync(paths.stateDir)) {
      const problem = stateDirProblem(paths);
      if (problem) io.err(`agent-hub uninstall: left ${paths.stateDir} in place: ${problem}.\n`);
      else {
        removeStateDir(paths, flags.keepData, running > 0);
        if (running > 0) {
          io.out(
            `Kept hosts/, host.token and logs/ in ${paths.stateDir}: ${running} hub agent(s) still run.\n`,
          );
        }
      }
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
