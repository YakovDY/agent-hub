/**
 * `agent-hub uninstall [--yes] [--keep-data] [--stop-hosts]` (story 1.6; R8; AD-28): bootout
 * and delete the plist, undo each connected plugin's setup (Claude: restore `settings.json`
 * byte-exact when the manifest's post-install hash still matches, else remove only the
 * `agent-hub` groups; remove the MCP server it added), remove our link and the state dir.
 *
 * Live hub agents (E02 AD-47, story 3): the plan and the output list every live session host
 * (session id, pid, project root). Without `--stop-hosts` they keep running and the state
 * dir keeps `hosts/`, `host.token` and `logs/` for them; with it each gets
 * `stop {interrupt: true}` and SIGTERM after 10 s if still alive, then the normal removal.
 *
 * FB-49 P10 (AD-115): the Claude-specific restore lives in `@agent-hub/provider-claude/setup`.
 */

import { existsSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { defaultPackages } from "@agent-hub/core/internal/config-defaults";
import { ipc as defaultIpc } from "@agent-hub/platform/ipc";
import { installRoot, listVersions, readCurrent, removeCurrent } from "@agent-hub/platform/layout";
import { NPM_DIR } from "@agent-hub/platform/npm-package";
import type { ServiceManager } from "@agent-hub/platform/service";
import {
  hostPlatform,
  type InstallContext,
  type InstallPaths,
  installPaths,
} from "../install/context.ts";
import {
  type HostEntry,
  type HostSource,
  listHosts,
  type StopOutcome,
  stopHost,
} from "../install/hosts.ts";
import { isOurLink } from "../install/link.ts";
import { readManifest } from "../install/manifest.ts";
import { connectedSetups, type LoadedSetup, setupContext } from "../install/providers.ts";
import { buildService } from "../install/service.ts";
import { Exit, type Io } from "../io.ts";
import { confirm, stepOf } from "./install.ts";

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
function isHostFile(name: string, pipes: boolean): boolean {
  if (name === "hosts" || name === "host.token" || name === "logs") return true;
  // win32: the hosts' pipe names live in hub.db, so a running host needs it to stay findable.
  return pipes && (name === "hub.db" || name.startsWith("hub.db-"));
}

/** win32 hosts are found by their records in `hub.db`, not by socket files. */
function hostSource(ctx: InstallContext, paths: InstallPaths): HostSource {
  return { ...(ctx.ipc ? { ipc: ctx.ipc } : {}), hubDb: join(paths.stateDir, "hub.db") };
}

function pipes(ctx: InstallContext): boolean {
  return (ctx.ipc ?? defaultIpc).pipes;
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

function hostsPlan(hosts: readonly HostEntry[], flags: UninstallFlags): string[] {
  if (hosts.length === 0) return ["Hub agents: none running"];
  return [
    flags.stopHosts
      ? `Hub agents: ${hosts.length} running; stop each (stop with interrupt, SIGTERM after 10 s)`
      : `Hub agents: ${hosts.length} running; leave them running (--stop-hosts stops them)`,
    ...hosts.map((host) => `  ${hostLine(host)}`),
  ];
}

/** The command that removes leftover folders by hand (PowerShell and cmd both run it). */
function removeFoldersCommand(paths: readonly string[]): string {
  const list = paths.map((path) => `'${path.replaceAll("'", "''")}'`).join(",");
  return `powershell -NoProfile -Command "Remove-Item -Recurse -Force ${list}"`;
}

/** The install root of the bundle layout, or of the default place when run from a checkout. */
function bundleRoot(ctx: InstallContext): string | null {
  if (ctx.layout.kind === "bundle") return ctx.layout.installRoot;
  try {
    return installRoot({ platform: hostPlatform(ctx), env: ctx.env });
  } catch {
    return null;
  }
}

/** The version folders of the install root that are ours (a valid `bundle.json`). */
function versionFolders(root: string): string[] {
  return listVersions(root).map((name) => join(root, "versions", name));
}

/** The plan lines for a bundle's `current` and version folders; from a checkout, what stays. */
function bundleLines(
  ctx: InstallContext,
  hosts: readonly HostEntry[],
  flags: UninstallFlags,
): string[] {
  const root = bundleRoot(ctx);
  if (root === null) return [];
  const folders = versionFolders(root);
  const pointer = readCurrent(root) !== null;
  if (ctx.layout.kind !== "bundle") {
    return folders.length === 0 && !pointer
      ? []
      : [
          `Bundle install: ${root} stays (${folders.length} version folder(s)); remove it with its own agent-hub uninstall`,
        ];
  }
  const current = join(root, "current");
  if (hosts.length > 0 && !flags.stopHosts) {
    return [
      `Bundle: ${current} and ${folders.length} version folder(s) (leave: hub agents run from them)`,
    ];
  }
  const lines = [`Bundle: ${current} (${pointer ? "remove" : "not our link: leave"})`];
  if (existsSync(join(root, NPM_DIR))) {
    lines.push(`Kept package files: ${join(root, NPM_DIR)} (remove)`);
  }
  if (hostPlatform(ctx) === "win32") {
    lines.push(
      `Bundle versions stay (this node.exe runs from one): ${removeFoldersCommand(folders)}`,
    );
  } else {
    lines.push(...folders.map((folder) => `Bundle version: ${folder} (remove)`));
  }
  return lines;
}

function planText(
  ctx: InstallContext,
  paths: InstallPaths,
  service: ServiceManager,
  setupLines: readonly string[],
  flags: UninstallFlags,
  hosts: readonly HostEntry[],
  stuck: boolean,
): string {
  const { keepData } = flags;
  const keepHosts = hosts.length > 0 && !flags.stopHosts;
  const stateProblem = existsSync(paths.stateDir) ? stateDirProblem(paths) : "absent";
  return [
    "agent-hub uninstall plan",
    "",
    ...service.planUninstall(),
    ...setupLines,
    `Link: ${paths.link} (${isOurLink(ctx, paths) ? "remove" : "not ours or absent: leave"})`,
    ...hostsPlan(hosts, flags),
    ...bundleLines(ctx, hosts, flags),
    `State dir: ${paths.stateDir} (${
      stateProblem !== null
        ? `leave: ${stateProblem}`
        : stuck
          ? "leave: a setup above cannot be undone now"
          : keepData || keepHosts
            ? `remove all but ${[
                ...(keepData ? ["hub.db*", "backup/"] : []),
                ...(keepHosts
                  ? [
                      "hosts/",
                      "host.token",
                      "logs/",
                      // win32: the records in hub.db, unless --keep-data already lists it.
                      ...(pipes(ctx) && !keepData ? ["hub.db*"] : []),
                    ]
                  : []),
              ].join(", ")}`
            : "remove"
    })`,
    "",
  ].join("\n");
}

function removeStateDir(
  paths: InstallPaths,
  keepData: boolean,
  keepHosts: boolean,
  hostPipes: boolean,
): void {
  if (!keepData && !keepHosts) {
    rmSync(paths.stateDir, { recursive: true, force: true });
    return;
  }
  for (const name of readdirSync(paths.stateDir)) {
    if (keepData && isKeptData(name)) continue;
    if (keepHosts && isHostFile(name, hostPipes)) continue;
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
  const hosts = await listHosts(paths.hostsDir, paths.hostToken, undefined, hostSource(ctx, paths));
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
          ? stopHost(
              paths.hostsDir,
              paths.hostToken,
              host,
              ctx.hostStopGraceMs,
              undefined,
              undefined,
              ctx.ipc,
            )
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
  // The setups that wrote the manifest are undone even when the config no longer lists them.
  // Without a readable manifest nothing says what was set up, so the default setups must be tried: a
  // failure to load it then keeps the state dir with the backups instead of deleting them.
  const service = await buildService(ctx, paths, manifest);
  const recorded = manifest?.setups ?? defaultPackages();
  const connected = await connectedSetups(paths, ctx.setupLoader, recorded);
  const stuck = connected.failures.filter((failure) => recorded.includes(failure.specifier));
  const runs = connected.setups.map((loaded: LoadedSetup) => ({
    loaded,
    context: setupContext(ctx, paths, loaded.setup, connected.config, manifest?.record ?? null),
  }));
  for (const failure of connected.failures) {
    io.err(`agent-hub uninstall: ${failure.message}; its setup is not undone.\n`);
  }
  if (stuck.length > 0) {
    io.err(
      `agent-hub uninstall: the manifest and the state dir stay, so the setup above can be undone later (fix it, then run ${ctx.cliBin.endsWith(".mjs") ? `node ${ctx.cliBin}` : ctx.cliBin} uninstall).\n`,
    );
  }

  try {
    // No busy retry here: while the core runs it holds every host's one connection.
    const hosts = await listHosts(paths.hostsDir, paths.hostToken, 0, hostSource(ctx, paths));
    const setupLines = runs.flatMap((run) =>
      run.loaded.setup.uninstallPlan(run.context, manifest?.record ?? null),
    );
    io.out(planText(ctx, paths, service, setupLines, flags, hosts, stuck.length > 0));
  } catch (error) {
    io.err(`agent-hub uninstall: ${error instanceof Error ? error.message : String(error)}\n`);
    return Exit.error;
  }
  if (!(await confirm(io, flags.yes, "uninstall"))) return Exit.error;

  let step = "service";
  try {
    // 1. Stop the core and delete the service definition (launchd: bootout, then the plist).
    for (const note of await service.uninstall((name) => {
      step = name;
    })) {
      io.out(`${note}\n`);
    }

    // 2. Each plugin's own undo (Claude: the settings restore and the MCP server it added).
    step = "settings";
    for (const run of runs) {
      await run.loaded.setup.uninstall(run.context, manifest?.record ?? null, {
        out: (text) => io.out(text),
        err: (text) => io.err(text),
      });
    }

    // 3. Link.
    step = "link";
    if (isOurLink(ctx, paths)) rmSync(paths.link, { force: true });

    // 4. Hub agents (the core is stopped: list them, and stop them with --stop-hosts).
    step = "hosts";
    const running = await handleHosts(io, ctx, paths, flags.stopHosts);

    // 5. State dir (what running hosts need stays).
    step = "state dir";
    if (existsSync(paths.stateDir) && stuck.length === 0) {
      const problem = stateDirProblem(paths);
      if (problem) io.err(`agent-hub uninstall: left ${paths.stateDir} in place: ${problem}.\n`);
      else {
        removeStateDir(paths, flags.keepData, running > 0, pipes(ctx));
        if (running > 0) {
          io.out(
            `Kept ${pipes(ctx) ? "hosts/, host.token, logs/ and hub.db*" : "hosts/, host.token and logs/"} in ${paths.stateDir}: ${running} hub agent(s) still run.\n`,
          );
        }
      }
    }

    // 6. A bundle's `current` and its version folders, last: this very process runs from them.
    // Only what is ours (a link into versions/, folders with a valid bundle.json), never while a
    // hub agent still runs from them; on Windows the running node.exe cannot be deleted, so the
    // folders stay and the one command that removes them is printed. From a checkout nothing of
    // a bundle is touched; the path that stays is named.
    step = "bundle";
    const root = bundleRoot(ctx);
    if (root !== null && stuck.length === 0) {
      const folders = versionFolders(root);
      if (ctx.layout.kind !== "bundle") {
        if (folders.length > 0) {
          io.out(
            `Left the bundle install in ${root}; remove it with its own agent-hub uninstall.\n`,
          );
        }
      } else if (running > 0) {
        io.out(
          `Kept ${join(root, "current")} and ${join(root, "versions")}: ${running} hub agent(s) still run from them.\n`,
        );
      } else if (hostPlatform(ctx) === "win32") {
        removeCurrent(root);
        rmSync(join(root, NPM_DIR), { recursive: true, force: true });
        io.out(
          `Left the version folders (this node.exe runs from one). Remove them with:\n  ${removeFoldersCommand(folders)}\n`,
        );
      } else {
        removeCurrent(root);
        for (const folder of folders) rmSync(folder, { recursive: true, force: true });
        rmSync(join(root, NPM_DIR), { recursive: true, force: true });
        for (const dir of [join(root, "versions"), root]) {
          try {
            rmdirSync(dir);
          } catch {
            // Not empty (something else lives there): left alone.
          }
        }
      }
    }
  } catch (error) {
    io.err(
      `agent-hub uninstall: failed at ${stepOf(error, step)}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return Exit.error;
  }
  if (stuck.length > 0) {
    io.err(
      `agent-hub uninstall: partly uninstalled; not undone: ${stuck.map((failure) => failure.specifier).join(", ")}. ${paths.stateDir} is kept.\n`,
    );
    return Exit.error;
  }
  io.out("agent-hub is uninstalled.\n");
  return Exit.ok;
}
