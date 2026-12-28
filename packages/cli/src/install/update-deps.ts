/**
 * The real parts of an update run (FB-64 D4) for `agent-hub update-run`, `update` and `rollback`:
 * the platform's `RunDeps` filled from the install context (the service manager the install
 * recorded, the state dir, the version folders). Tests replace any part through
 * `ctx.updateParts`.
 */

import { execFile } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statfsSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { AdminProviders } from "@agent-hub/contract";
import {
  type BundleLayout,
  bundleNodeRelative,
  isVersionName,
  listVersions,
  readCurrent,
  realPathOf,
  switchCurrent,
  VERSIONS_NAME,
} from "@agent-hub/platform/layout";
import { identify, isAlive, startTimeOf } from "@agent-hub/platform/lifecycle";
import { completeVersion, npmWayOut, pruneNpmFiles } from "@agent-hub/platform/npm-package";
import { runTool, type ToolResult } from "@agent-hub/platform/service";
import { npmOptionsOf, UpdateFetchError } from "@agent-hub/platform/update-fetch";
import { DEFAULT_RUN_TIMES, type RunDeps, type RunOptions } from "@agent-hub/platform/update-run";
import {
  copyStore,
  readStoreSchema,
  removeStoreFiles,
  restoreStore,
} from "@agent-hub/platform/update-store";
import {
  AdminResponseError,
  adminRequest,
  adminSocketPath,
  CoreUnreachableError,
} from "../admin-client.ts";
import { type InstallContext, installPaths, readInstallConfig } from "./context.ts";
import { readManifest } from "./manifest.ts";
import { fetchMeta } from "./preflight.ts";
import { refreshRuntimeNode } from "./runtime-node.ts";
import { sdkFetchOptions } from "./sdk.ts";
import { buildService } from "./service.ts";

/** The CLI of a version folder: `agent-hub.mjs`, run by that folder's own node. */
export function versionCommand(
  layout: BundleLayout,
  version: string,
): { node: string; cli: string; core: string; dir: string } {
  const dir = join(layout.installRoot, VERSIONS_NAME, version);
  const modules = join(dir, "node_modules", "@agent-hub");
  return {
    dir,
    node: join(dir, bundleNodeRelative()),
    cli: join(modules, "cli", "bin", "agent-hub.mjs"),
    core: join(modules, "core", "dist", "main.js"),
  };
}

/** Runs a program of a version folder with this context's environment (HOME, AGENT_HUB_HOME, …). */
export function runWithEnv(
  ctx: InstallContext,
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<ToolResult> {
  return new Promise((done) => {
    try {
      execFile(
        command,
        args,
        {
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
          env: { ...process.env, ...ctx.env },
        },
        (error, stdout, stderr) =>
          done({
            ok: !error,
            code: error ? String((error as NodeJS.ErrnoException).code ?? "error") : "0",
            stdout: String(stdout),
            stderr: String(stderr).trim(),
          }),
      );
    } catch (error) {
      done({ ok: false, code: "error", stdout: "", stderr: String(error) });
    }
  });
}

/**
 * The context with the port offset the install recorded in its manifest (when there is one), so
 * that every child (`install --yes`, `install --dry-run`) works with the same ports as the
 * running hub and not only with the offset of the terminal it was started from.
 */
export function withInstalledOffset(ctx: InstallContext): InstallContext {
  const offset = readManifest(installPaths(ctx).manifest)?.service.portOffset;
  return offset === undefined
    ? ctx
    : { ...ctx, env: { ...ctx.env, AGENT_HUB_PORT_OFFSET: String(offset) } };
}

/**
 * The version's own `core --check-store <copy>`: it opens the copy of the store, migrates it and
 * closes it (no ports, no plugins). The schema of the copy, or a code (`migration`, …).
 */
export async function checkStoreOf(
  ctx: InstallContext,
  version: string,
  copy: string,
): Promise<{ schema: number } | { code: string }> {
  if (ctx.layout.kind !== "bundle") return { code: "migration" };
  const command = versionCommand(ctx.layout, version);
  const result = await runWithEnv(
    ctx,
    command.node,
    [command.core, "--check-store", copy],
    120_000,
  );
  const line = `${result.stdout}\n${result.stderr}`
    .split("\n")
    .map((text) => text.trim())
    .find((text) => text.startsWith("{"));
  let parsed: { schema?: unknown; code?: unknown } = {};
  try {
    parsed = line === undefined ? {} : JSON.parse(line);
  } catch {
    parsed = {};
  }
  if (result.ok && typeof parsed.schema === "number") return { schema: parsed.schema };
  return { code: typeof parsed.code === "string" ? parsed.code : "migration" };
}

/** What the page of 0.3.x, which may have started the run, has words for. */
const OLD_CODES: Partial<Record<string, string>> = {
  npm_network: "network",
  npm_not_found: "not_found",
  npm_hash: "hash",
  space: "space",
  unpack: "unpack",
};

/** Free space the run wants beyond the new version itself: two copies of the store and some room. */
const ROOM_BYTES = 50 * 1024 * 1024;

export async function buildRunDeps(ctx: InstallContext): Promise<RunDeps> {
  const layout = ctx.layout;
  if (layout.kind !== "bundle") throw new Error("updates need a bundle install");
  const parts = ctx.updateParts ?? {};
  const paths = installPaths(ctx);
  const manifest = readManifest(paths.manifest);
  const configCtx = withInstalledOffset(ctx);
  const { apiPort } = readInstallConfig(configCtx, paths);
  const service = parts.service ?? (await buildService(ctx, paths, manifest));
  const socketPath = adminSocketPath(ctx.env);
  const root = layout.installRoot;
  const db = join(paths.stateDir, "hub.db");
  const logFile = join(paths.logsDir, "update-run.log");
  const now = parts.now ?? (() => new Date());

  const coreGone = async (): Promise<boolean> => {
    try {
      await adminRequest("GET", "/admin/v1/status", { socketPath, timeoutMs: 1500 });
      return false;
    } catch (error) {
      if (error instanceof AdminResponseError) return false;
      if (
        !(error instanceof CoreUnreachableError) &&
        (error as NodeJS.ErrnoException).code === undefined
      ) {
        return false;
      }
    }
    if ((await fetchMeta(apiPort, 1000)) !== null) return false;
    try {
      const lock = JSON.parse(readFileSync(join(paths.stateDir, "core.lock"), "utf8")) as {
        pid?: unknown;
        startTime?: unknown;
      };
      // The pid together with its start time: a reused pid is not the core.
      if (typeof lock.pid === "number" && isAlive(lock.pid)) {
        const state = await identify({
          pid: lock.pid,
          startTime: typeof lock.startTime === "string" ? lock.startTime : null,
        });
        if (state === "same" || state === "unknown") return false;
      }
    } catch {
      // no lock file: gone
    }
    return true;
  };

  const log = (line: string): void => {
    try {
      mkdirSync(paths.logsDir, { recursive: true, mode: 0o700 });
      appendFileSync(logFile, `${now().toISOString()} ${line}\n`, { mode: 0o600 });
    } catch {
      // a log that cannot be written never stops a run
    }
  };

  const run = (command: string, args: string[], timeoutMs: number) =>
    runWithEnv(configCtx, command, args, timeoutMs);

  // FB-118: a run without `install` must not leave the service on the other version's node. A
  // failure never stops a run: the older copy stays and the watch decides.
  const followRuntimeNode = (): void => {
    const version = readCurrent(root)?.version;
    if (version === undefined) return;
    try {
      refreshRuntimeNode(layout, version);
    } catch (error) {
      log(`runtime node not copied: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const deps: RunDeps = {
    stateDir: paths.stateDir,
    times: parts.times ?? DEFAULT_RUN_TIMES,
    pid: process.pid,
    now,
    mono: parts.mono ?? (() => performance.now()),
    sleep: parts.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms))),
    startTimeOf,
    identify: (record) => identify({ pid: record.pid, startTime: record.startTime }),
    backupPath: (from, to) => join(paths.backupDir, `hub-update-${from}-to-${to}.db`),
    currentVersion: () => readCurrent(root)?.version ?? null,
    startProblem: () => service.startProblem(),
    async prepare(to, back) {
      // The new version, and the one to return to: each folder is there and its node starts.
      for (const version of [to, back]) {
        if (!listVersions(root).includes(version)) return "files";
        const started = await run(versionCommand(layout, version).node, ["--version"], 10_000);
        if (!started.ok) return "node";
      }
      // FB-105: both get the package their release leaves out, while the core still runs. A
      // version 0.3.x downloaded gets it here.
      for (const version of [to, back]) {
        try {
          const options = sdkFetchOptions(ctx, paths);
          await completeVersion(versionCommand(layout, version).dir, npmOptionsOf(options));
        } catch (error) {
          const way = npmWayOut(error, "agent-hub update").trim();
          log(
            `package of ${version}: ${error instanceof Error ? error.message : String(error)} ${way}`,
          );
          return (error instanceof UpdateFetchError && OLD_CODES[error.code]) || "prepare";
        }
      }
      try {
        const stats = statfsSync(paths.stateDir);
        const free = Number(stats.bavail) * Number(stats.bsize);
        const size = existsSync(db) ? statSync(db).size : 0;
        if (free < size * 2 + ROOM_BYTES) return "space";
      } catch {
        // cannot tell: the copy itself fails loudly when there is no room
      }
      return null;
    },
    async checkStore(to, copy) {
      if (parts.checkStore) return parts.checkStore(to, copy);
      return checkStoreOf(configCtx, to, copy);
    },
    async stopCore() {
      return (await service.stop()).ok;
    },
    coreGone,
    async startCore() {
      followRuntimeNode();
      return (await service.start()).ok;
    },
    copyStore: (dest) => copyStore(db, dest),
    storeSchema: () => readStoreSchema(db),
    restoreStore: (copy, known) => restoreStore(copy, db, known),
    walLeft: () => existsSync(`${db}-wal.replaced`),
    removeFile: (path) => removeStoreFiles(path),
    switchTo(version) {
      switchCurrent(root, version);
      followRuntimeNode();
    },
    async dryRun(version) {
      if (parts.dryRun) return parts.dryRun(version);
      const command = versionCommand(layout, version);
      const result = await run(command.node, [command.cli, "install", "--dry-run"], 120_000);
      return result.ok;
    },
    async install(version) {
      if (parts.install) return parts.install(version);
      const command = versionCommand(layout, version);
      const result = await run(
        command.node,
        [command.cli, "install", "--yes", "--no-wait"],
        180_000,
      );
      return result.ok;
    },
    meta: async () => {
      const meta = await fetchMeta(apiPort, 1500);
      return meta === null ? null : { coreVersion: meta.coreVersion, epoch: meta.epoch };
    },
    async providersOn() {
      try {
        const answer = AdminProviders.parse(
          await adminRequest("GET", "/admin/v1/providers", { socketPath, timeoutMs: 3000 }),
        );
        // The first entry is the required first-party provider.
        return answer.providers.find((entry) => entry.index === 0)?.state === "on";
      } catch {
        return false;
      }
    },
    prune(keep) {
      return pruneVersions(ctx, layout, paths.hostsDir, keep, parts.hostVersions);
    },
    log,
  };
  return deps;
}

/**
 * After a success: every version folder that is neither `keep` nor used by a running session
 * host is removed. When the hosts cannot all be read, or the OS gives no command line, nothing is.
 */
async function pruneVersions(
  ctx: InstallContext,
  layout: BundleLayout,
  hostsDir: string,
  keep: readonly string[],
  injected?: () => Promise<ReadonlySet<string> | null>,
): Promise<void> {
  const used = injected ? await injected() : await hostVersions(ctx, layout, hostsDir);
  if (used === null) return;
  for (const version of listVersions(layout.installRoot)) {
    if (keep.includes(version) || used.has(version)) continue;
    rmSync(join(layout.installRoot, VERSIONS_NAME, version), { recursive: true, force: true });
  }
  pruneNpmFiles(layout.installRoot);
}

/**
 * The version a process runs from: the path of its executable (a session host renames itself, so
 * its command line names no folder). macOS: the first `txt` file `lsof` names; Linux: `/proc/<pid>/exe`.
 * Null when it cannot be read.
 */
export async function executableOf(
  pid: number,
  platform: string = process.platform,
): Promise<string | null> {
  if (platform === "linux") {
    try {
      return readlinkSync(`/proc/${pid}/exe`);
    } catch {
      return null;
    }
  }
  if (platform !== "darwin") return null;
  const out = await runTool(
    // By full path: the update run may start with a PATH that has no /usr/sbin.
    "/usr/sbin/lsof",
    ["-a", "-p", String(pid), "-d", "txt", "-Fn"],
    {
      timeoutMs: 3000,
    },
  );
  if (!out.ok) return null;
  const line = out.stdout.split("\n").find((entry) => entry.startsWith("n/"));
  return line === undefined ? null : line.slice(1);
}

/** The version folder named in `path` under `prefix` (`<root>/versions`), or null. */
export function versionIn(path: string, prefix: string): string | null {
  if (!path.startsWith(`${prefix}/`)) return null;
  return path.slice(prefix.length + 1).split("/")[0] || null;
}

/** A running session host: the version its process title names, when it names one. */
export interface HostProcess {
  pid: number;
  /** null: the title names none (a host of an older version); false: it cannot be trusted. */
  version: string | null | false;
}

/** The session hosts in `ps -axo pid=,args=` output, by their title `agent-hub-host <id> [<version>]`. */
export function hostProcesses(psOutput: string): HostProcess[] {
  const hosts: HostProcess[] = [];
  for (const line of psOutput.split("\n")) {
    const match = /^\s*(\d+)\s+agent-hub-host(?:\s+(.*))?$/.exec(line);
    if (!match) continue;
    const words = (match[2] ?? "").trim().split(/\s+/);
    const [, version, ...more] = words;
    hosts.push({
      pid: Number(match[1]),
      version:
        version === undefined
          ? null
          : more.length === 0 && isVersionName(version)
            ? version
            : false,
    });
  }
  return hosts;
}

/**
 * The version folders `hosts` use, or null when that cannot be told. The title decides; a host
 * whose title names none is read from its executable. FB-118: the shared copy of node names no
 * version, so such a host on it means "cannot be told".
 */
export async function versionsOfHosts(
  hosts: readonly HostProcess[],
  layout: Pick<BundleLayout, "installRoot" | "runtimeNode">,
  exeOf: (pid: number) => Promise<string | null> = executableOf,
): Promise<ReadonlySet<string> | null> {
  const used = new Set<string>();
  const prefix = join(layout.installRoot, VERSIONS_NAME);
  const shared = realPathOf(layout.runtimeNode);
  for (const host of hosts) {
    if (host.version === false) return null;
    if (host.version !== null) {
      used.add(host.version);
      continue;
    }
    const exe = await exeOf(host.pid);
    if (exe === null || exe === shared) return null;
    // A host started from a checkout or another place holds no version folder.
    const version = versionIn(exe, prefix);
    if (version !== null) used.add(version);
  }
  return used;
}

/**
 * The versions the running session hosts run from, or null when they cannot all be read. Hosts
 * are found by their process title, not through their sockets: a host takes one client, and the
 * core holds it.
 */
async function hostVersions(
  _ctx: InstallContext,
  layout: BundleLayout,
  _hostsDir: string,
): Promise<ReadonlySet<string> | null> {
  if (process.platform === "win32") return null;
  const listed = await runTool("/bin/ps", ["-axo", "pid=,args="], { timeoutMs: 5000 });
  if (!listed.ok) return null;
  return versionsOfHosts(hostProcesses(listed.stdout), layout);
}

export type { RunOptions };
