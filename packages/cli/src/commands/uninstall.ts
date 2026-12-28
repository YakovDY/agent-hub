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
import type { ProviderSetup, SetupContext } from "@agent-hub/contract/provider/setup";
import { defaultPackages } from "@agent-hub/core/internal/config-defaults";
import {
  installRoot,
  listVersions,
  RUNTIME_NAME,
  readCurrent,
  removeCurrent,
} from "@agent-hub/platform/layout";
import { NPM_DIR } from "@agent-hub/platform/npm-package";
import type { ServiceManager } from "@agent-hub/platform/service";
import {
  hostPlatform,
  type InstallContext,
  type InstallPaths,
  installPaths,
} from "../install/context.ts";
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

/** True for a state-dir entry that running agents need (`RunningAgents.keep`). */
function isAgentFile(name: string, keep: readonly string[]): boolean {
  return keep.some((entry) => {
    if (!entry.endsWith("*")) return name === entry.replace(/\/$/, "");
    const base = entry.slice(0, -1);
    return name === base || name.startsWith(`${base}-`);
  });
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

/** The running agents of every setup that knows about such, and what they need kept. */
interface Agents {
  lines: string[];
  keep: string[];
  /** Packages whose setup could not be asked: their agents may run too. */
  unasked: string[];
}

interface AgentSetup {
  setup: ProviderSetup;
  context: SetupContext;
}

async function runningAgents(
  setups: readonly AgentSetup[],
  hubRuns: boolean,
): Promise<Omit<Agents, "unasked">> {
  const lines: string[] = [];
  const keep = new Set<string>();
  for (const { setup, context } of setups) {
    const found = await setup.runningAgents?.(context, { hubRuns });
    if (!found || found.agents.length === 0) continue;
    lines.push(...found.agents);
    for (const entry of found.keep) keep.add(entry);
  }
  return { lines, keep: [...keep] };
}

function hostsPlan(hosts: Agents, flags: UninstallFlags): string[] {
  const count = hosts.lines.length;
  const unasked =
    hosts.unasked.length === 0
      ? []
      : [
          `Hub agents: unknown for ${hosts.unasked.join(", ")} (its setup cannot be loaded); any that run are left running`,
        ];
  if (count === 0) return unasked.length > 0 ? unasked : ["Hub agents: none running"];
  return [
    ...unasked,
    flags.stopHosts
      ? `Hub agents: ${count} running; stop each (stop with interrupt, SIGTERM after 10 s)`
      : `Hub agents: ${count} running; leave them running (--stop-hosts stops them)`,
    ...hosts.lines.map((line) => `  ${line}`),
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
  hosts: Agents,
  flags: UninstallFlags,
  stuck: boolean,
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
  if (stuck) {
    return [
      `Bundle: ${current} and ${folders.length} version folder(s) (leave: a setup above cannot be undone now)`,
    ];
  }
  if (hosts.lines.length > 0 && !flags.stopHosts) {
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
    const runtime = join(root, RUNTIME_NAME);
    if (existsSync(runtime)) lines.push(`Service's copy of node: ${runtime} (remove)`);
  }
  return lines;
}

function planText(
  ctx: InstallContext,
  paths: InstallPaths,
  service: ServiceManager,
  setupLines: readonly string[],
  flags: UninstallFlags,
  hosts: Agents,
  stuck: boolean,
): string {
  const { keepData } = flags;
  const keepHosts = hosts.lines.length > 0 && !flags.stopHosts;
  const stateProblem = existsSync(paths.stateDir) ? stateDirProblem(paths) : "absent";
  return [
    "agent-hub uninstall plan",
    "",
    ...service.planUninstall(),
    ...setupLines,
    `Link: ${paths.link} (${isOurLink(ctx, paths) ? "remove" : "not ours or absent: leave"})`,
    ...hostsPlan(hosts, flags),
    ...bundleLines(ctx, hosts, flags, stuck),
    `State dir: ${paths.stateDir} (${
      stateProblem !== null
        ? `leave: ${stateProblem}`
        : stuck
          ? "leave: a setup above cannot be undone now"
          : keepData || keepHosts
            ? `remove all but ${[
                ...(keepData ? ["hub.db*", "backup/"] : []),
                // `--keep-data` already lists hub.db*.
                ...(keepHosts
                  ? hosts.keep.filter((entry) => !(keepData && entry === "hub.db*"))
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
  agentFiles: readonly string[],
): void {
  if (!keepData && agentFiles.length === 0) {
    rmSync(paths.stateDir, { recursive: true, force: true });
    return;
  }
  for (const name of readdirSync(paths.stateDir)) {
    if (keepData && isKeptData(name)) continue;
    if (isAgentFile(name, agentFiles)) continue;
    rmSync(join(paths.stateDir, name), { recursive: true, force: true });
  }
}

/** "a, b and c". */
function andList(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * Lists the running agents again (the core is stopped now, so a busy one clears) and stops them
 * when asked. Returns how many may still run afterwards and what they need kept.
 */
async function handleHosts(
  io: Io,
  setups: readonly AgentSetup[],
  stop: boolean,
): Promise<{ running: number; keep: string[] }> {
  if (!stop) {
    const { lines, keep } = await runningAgents(setups, false);
    if (lines.length > 0) {
      const text = lines.map((line) => `  ${line}\n`).join("");
      io.out(`Hub agents left running (${lines.length}; --stop-hosts stops them):\n${text}`);
    }
    return { running: lines.length, keep };
  }
  let text = "";
  let running = 0;
  const keep = new Set<string>();
  for (const { setup, context } of setups) {
    const stopped = await setup.stopAgents?.(context);
    if (!stopped) continue;
    for (const agent of stopped.agents) {
      text += `  ${agent.line}: ${agent.outcome}\n`;
      if (!agent.running) continue;
      running += 1;
      for (const entry of stopped.keep) keep.add(entry);
    }
  }
  if (text !== "") io.out(`Hub agents:\n${text}`);
  return { running, keep: [...keep] };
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
  const defaults = defaultPackages();
  const recorded = manifest?.setups ?? defaults;
  const connected = await connectedSetups(paths, ctx.setupLoader, recorded);
  // Agents started by a default plugin may still run when the config no longer connects it, so
  // its setup is asked about them too; it is not undone unless it is in the lists above.
  const known = new Set([
    ...connected.setups.map((loaded) => loaded.specifier),
    ...connected.failures.map((failure) => failure.specifier),
  ]);
  const others = await connectedSetups(paths, ctx.setupLoader, defaults, {
    configVersion: 2,
    providers: [],
  });
  const unknownAgents = others.failures.filter((failure) => !known.has(failure.specifier));
  // A default plugin counts even when the manifest does not name it: its agents may still run.
  const stuck = [
    ...connected.failures.filter(
      ({ specifier }) => recorded.includes(specifier) || defaults.includes(specifier),
    ),
    ...unknownAgents,
  ];
  const context = (loaded: LoadedSetup) =>
    setupContext(ctx, paths, loaded.setup, connected.config, manifest?.record ?? null);
  const runs = connected.setups.map((loaded: LoadedSetup) => ({
    loaded,
    context: context(loaded),
  }));
  const agentSetups: AgentSetup[] = [
    ...connected.setups,
    ...others.setups.filter((loaded) => !known.has(loaded.specifier)),
  ].map((loaded) => ({ setup: loaded.setup, context: context(loaded) }));
  for (const failure of [...connected.failures, ...unknownAgents]) {
    io.err(`agent-hub uninstall: ${failure.message}; its setup is not undone.\n`);
  }
  if (stuck.length > 0) {
    io.err(
      `agent-hub uninstall: the manifest and the state dir stay, so the setup above can be undone later (fix it, then run ${ctx.cliBin.endsWith(".mjs") ? `node ${ctx.cliBin}` : ctx.cliBin} uninstall).\n`,
    );
  }

  try {
    const hosts: Agents = {
      ...(await runningAgents(agentSetups, true)),
      unasked: [...connected.failures, ...unknownAgents].map((failure) => failure.specifier),
    };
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
    const { running, keep } = await handleHosts(io, agentSetups, flags.stopHosts);

    // 5. State dir (what running hosts need stays).
    step = "state dir";
    if (existsSync(paths.stateDir) && stuck.length === 0) {
      const problem = stateDirProblem(paths);
      if (problem) io.err(`agent-hub uninstall: left ${paths.stateDir} in place: ${problem}.\n`);
      else {
        removeStateDir(paths, flags.keepData, keep);
        if (running > 0) {
          io.out(
            `Kept ${andList(keep)} in ${paths.stateDir}: ${running} hub agent(s) still run.\n`,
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
        rmSync(join(root, RUNTIME_NAME), { recursive: true, force: true });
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
