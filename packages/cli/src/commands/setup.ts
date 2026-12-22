/**
 * `agent-hub setup [--yes] [--no-open]` (FB-98 D3, CLI half): what the installer scripts run with
 * the freshly unpacked version's own node. Only in a bundle. Checks first (Claude Code found and
 * signed in, ports), then points `current` at this version and runs the ordinary `install`
 * (its plan and its one question stay), then says where the hub runs and opens the browser with
 * a one-time pairing address. Any failure or a "no" puts `current` back. It removes nothing old.
 */

import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { delimiter, join } from "node:path";
import { AdminPairingCode } from "@agent-hub/contract";
import { readCurrent, removeCurrent, switchCurrent } from "@agent-hub/platform/layout";
import { completeVersion, npmWayOut } from "@agent-hub/platform/npm-package";
import { system32 } from "@agent-hub/platform/os";
import { inWsl } from "@agent-hub/platform/tailscale";
import { npmOptionsOf } from "@agent-hub/platform/update-fetch";
import { copyStore } from "@agent-hub/platform/update-store";
import { adminRequest, adminSocketPath } from "../admin-client.ts";
import { readStatus } from "../doctor/sources.ts";
import { writeAtomic } from "../install/atomic.ts";
import {
  hostPlatform,
  type InstallContext,
  type InstallPaths,
  installPaths,
  readInstallConfig,
  type SetupHost,
} from "../install/context.ts";
import { readManifest } from "../install/manifest.ts";
import { connectedSetups, setupContext } from "../install/providers.ts";
import { fetchLine, sdkFetchOptions } from "../install/sdk.ts";
import { buildService } from "../install/service.ts";
import { checkStoreOf } from "../install/update-deps.ts";
import { Exit, type Io } from "../io.ts";
import { installCommand } from "./install.ts";

export const SETUP_USAGE = `Usage: agent-hub setup [--yes] [--no-open]

  --yes       apply without asking
  --no-open   do not open the browser
`;

const BASE_API = 47800;
const BASE_HOOK = 47801;
const PAIR_STEP = 10;
const PAIRS = 10;
const WINDOWS_NETSTAT = "/mnt/c/Windows/System32/netstat.exe";
const WINDOWS_EXPLORER = "/mnt/c/Windows/explorer.exe";
const TOOL_MS = 3_000;

/** The listening ports in Windows' `netstat -an` text (`TCP 0.0.0.0:47800 0.0.0.0:0 LISTENING`). */
export function parseNetstat(text: string): Set<number> {
  const ports = new Set<number>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\b/i.exec(line);
    if (match?.[1] !== undefined) ports.add(Number(match[1]));
  }
  return ports;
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

/** Runs one program without a shell; true when it started (`explorer.exe` exits 1 on success). */
function start(file: string, args: string[], ignoreExit: boolean): Promise<boolean> {
  return new Promise((done) => {
    try {
      execFile(file, args, { timeout: TOOL_MS, windowsHide: true }, (error) => {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        done(error === null || (ignoreExit && typeof code === "number"));
      });
    } catch {
      done(false);
    }
  });
}

function defaultHost(ctx: InstallContext): SetupHost {
  const platform = process.platform;
  return {
    portFree: canBind,
    windowsNetstat: () =>
      !inWsl() || !existsSync(WINDOWS_NETSTAT)
        ? Promise.resolve(null)
        : new Promise((done) =>
            execFile(
              WINDOWS_NETSTAT,
              ["-an"],
              { timeout: TOOL_MS, maxBuffer: 4 * 1024 * 1024 },
              (error, stdout) => done(error ? null : String(stdout)),
            ),
          ),
    openBrowser: async (url) => {
      if (platform === "darwin") return start("open", [url], false);
      if (platform === "win32")
        return start(
          system32("rundll32.exe", ctx.env),
          ["url.dll,FileProtocolHandler", url],
          false,
        );
      if (inWsl()) {
        return existsSync(WINDOWS_EXPLORER) ? start(WINDOWS_EXPLORER, [url], true) : false;
      }
      if (!ctx.env.DISPLAY && !ctx.env.WAYLAND_DISPLAY) return false;
      return start("xdg-open", [url], false);
    },
  };
}

function writeAtomicText(path: string, text: string, mode: number): void {
  writeAtomic(path, Buffer.from(text, "utf8"), mode);
}

/** Writes `apiPort` and `hookPort` into `config.json`, after a backup of what was there. */
function writePorts(ctx: InstallContext, paths: InstallPaths, api: number, hook: number): void {
  mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
  chmodSync(paths.stateDir, 0o700);
  let raw: Record<string, unknown> = {};
  if (existsSync(paths.config)) {
    const bytes = readFileSync(paths.config);
    raw = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
    mkdirSync(paths.backupDir, { recursive: true, mode: 0o700 });
    const stamp = ctx.now().toISOString().replaceAll(":", "-");
    writeAtomic(join(paths.backupDir, `config.${stamp}.json`), bytes, 0o600);
  }
  writeAtomicText(
    paths.config,
    `${JSON.stringify({ ...raw, apiPort: api, hookPort: hook }, null, 2)}\n`,
    0o600,
  );
}

type PortChoice = { ok: true; lines: string[] } | { ok: false; line: string };

/**
 * Ports (step 2): a config with ports or an existing install keeps them. Otherwise 47800/47801
 * when nothing but this state folder's own core holds them, else the next free pair (47810/47811,
 * ... up to 47890), written to `config.json`. WSL also looks at the Windows side.
 */
async function choosePorts(
  ctx: InstallContext,
  paths: InstallPaths,
  host: SetupHost,
): Promise<PortChoice> {
  let raw: Record<string, unknown> = {};
  try {
    raw = existsSync(paths.config)
      ? (JSON.parse(readFileSync(paths.config, "utf8")) as Record<string, unknown>)
      : {};
  } catch {
    return { ok: true, lines: [] }; // install's own check reports an unreadable config
  }
  const config = readInstallConfig(ctx, paths);
  if (raw.apiPort !== undefined || raw.hookPort !== undefined || readManifest(paths.manifest)) {
    return {
      ok: true,
      lines: [`Ports: keeping the ones already chosen (${config.apiPort} and ${config.hookPort}).`],
    };
  }
  const windows = parseNetstat((await host.windowsNetstat()) ?? "");
  const own = await readStatus(adminSocketPath(ctx.env));
  for (let step = 0; step < PAIRS; step += 1) {
    const api = BASE_API + step * PAIR_STEP;
    const hook = BASE_HOOK + step * PAIR_STEP;
    const [apiNow, hookNow] = [api + config.portOffset, hook + config.portOffset];
    const ours = own !== null && own.ports.api === apiNow && own.ports.hook === hookNow;
    const free =
      !windows.has(apiNow) &&
      !windows.has(hookNow) &&
      (await host.portFree(apiNow)) &&
      (await host.portFree(hookNow));
    if (!ours && !free) continue;
    if (step === 0) {
      return {
        ok: true,
        lines: [
          `Ports: ${apiNow} and ${hookNow} ${ours ? "are held by this hub's own core" : "are free"}.`,
        ],
      };
    }
    writePorts(ctx, paths, api, hook);
    return {
      ok: true,
      lines: [
        `Ports: ${BASE_API + config.portOffset} and ${BASE_HOOK + config.portOffset} are taken by something else; using ${apiNow} and ${hookNow} (written to ${paths.config}).`,
      ],
    };
  }
  return {
    ok: false,
    line: "no free pair of ports from 47800 up to 47891 was found; free some, or set apiPort and hookPort in config.json, then run this command again.",
  };
}

/** The one-time pairing address from the admin endpoint (as `pair` asks), or null. */
async function pairingUrl(ctx: InstallContext): Promise<string | null> {
  try {
    const code = AdminPairingCode.parse(
      await adminRequest("POST", "/admin/v1/pairing-codes", {
        socketPath: adminSocketPath(ctx.env),
        ...(ctx.ipc ? { ipc: ctx.ipc } : {}),
      }),
    );
    return code.url;
  } catch {
    return null;
  }
}

function onPath(ctx: InstallContext, dir: string): boolean {
  const win = hostPlatform(ctx) === "win32";
  const fold = (path: string) => (win ? path.toLowerCase() : path);
  return (ctx.env.PATH ?? "")
    .split(win ? ";" : delimiter)
    .some((entry) => entry !== "" && fold(entry.replace(/[\\/]+$/, "")) === fold(dir));
}

/** Step 4's end: the browser with a one-time address; the address is never printed without a TTY. */
async function openHub(
  io: Io,
  ctx: InstallContext,
  host: SetupHost,
  paths: InstallPaths,
  noOpen: boolean,
  command: string,
): Promise<void> {
  if (!noOpen) {
    const url = await pairingUrl(ctx);
    if (url !== null) {
      let opened = false;
      try {
        opened = await host.openBrowser(url);
      } catch {
        opened = false;
      }
      if (opened) {
        io.out("Opened the hub in your browser; the page pairs it with a one-time code.\n");
        return;
      }
      if (io.isTty) {
        io.out(
          `No browser could be opened. Open this address yourself (it works once):\n  ${url}\n`,
        );
        return;
      }
    }
  }
  io.out(`Next step: ${command} pair\n`);
}

/** One try to start the service again, so that a failed install does not leave the hub down. */
async function tryStartAgain(io: Io, ctx: InstallContext, paths: InstallPaths): Promise<void> {
  try {
    const service =
      ctx.updateParts?.service ?? (await buildService(ctx, paths, readManifest(paths.manifest)));
    const started = await service.start();
    io.err(
      started.ok
        ? "agent-hub setup: the service was started again.\n"
        : "agent-hub setup: the service could not be started again.\n",
    );
  } catch (error) {
    io.err(
      `agent-hub setup: the service could not be started again (${error instanceof Error ? error.message : String(error)}).\n`,
    );
  }
}

function putBack(io: Io, root: string, before: { version: string } | null, current: string): void {
  try {
    if (before === null) {
      removeCurrent(root);
      io.err(`agent-hub setup: ${current} is removed again (there was none before).\n`);
    } else {
      switchCurrent(root, before.version);
      io.err(`agent-hub setup: ${current} points to version ${before.version} again.\n`);
    }
  } catch (error) {
    io.err(
      `agent-hub setup: could not put ${current} back (${error instanceof Error ? error.message : String(error)}); check it by hand.\n`,
    );
  }
}

export async function setupCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  const flags = { yes: false, noOpen: false };
  for (const arg of args) {
    if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--no-open") flags.noOpen = true;
    else {
      io.err(`agent-hub setup: unknown option "${arg}".\n${SETUP_USAGE}`);
      return Exit.usage;
    }
  }
  const layout = ctx.layout;
  if (layout.kind !== "bundle") {
    io.err("agent-hub setup: this is a checkout, not a bundle; use agent-hub install.\n");
    return Exit.error;
  }
  const host: SetupHost = { ...defaultHost(ctx), ...ctx.setupHost };
  const paths = installPaths(ctx);
  const root = layout.installRoot;
  io.out(`Setting up agent-hub ${layout.version}.\n`);

  // 0. The package a release leaves out (FB-105): first, because the sign-in check uses it.
  let fetched: string[];
  try {
    const options = { ...sdkFetchOptions(ctx, paths), onNpmFetch: fetchLine(io) };
    fetched = (await completeVersion(layout.root, npmOptionsOf(options))).fetched;
  } catch (error) {
    io.err(`agent-hub setup: ${error instanceof Error ? error.message : String(error)}.\n`);
    io.err(npmWayOut(error, "the same install command (or agent-hub setup)"));
    io.err("agent-hub setup: nothing changed.\n");
    return Exit.error;
  }

  // 1. Checks before any change.
  const manifest = readManifest(paths.manifest);
  const connected = await connectedSetups(paths, ctx.setupLoader);
  const stops = connected.failures.map((failure) => `${failure.message}.`);
  for (const loaded of connected.setups) {
    if (loaded.setup.readiness === undefined) continue;
    const found = await loaded.setup.readiness(
      setupContext(ctx, paths, loaded.setup, connected.config, manifest?.record ?? null),
    );
    for (const line of found.found) io.out(`${line}\n`);
    for (const line of found.warnings) io.out(`Warning: ${line}\n`);
    stops.push(...found.stops);
  }
  if (stops.length > 0) {
    for (const line of stops) io.err(`agent-hub setup: ${line}\n`);
    io.err("agent-hub setup: nothing changed.\n");
    return Exit.error;
  }

  const before = readCurrent(root);
  const command = onPath(ctx, paths.linkDir) ? "agent-hub" : paths.link;

  // 5. The same version, already current and running: nothing to do.
  const running = await readStatus(adminSocketPath(ctx.env));
  if (before?.version === layout.version && running?.coreVersion === layout.version) {
    io.out(
      `agent-hub ${layout.version} is already installed and running at http://localhost:${running.ports.api}. Nothing ${fetched.length === 0 ? "" : "else "}to change.\n`,
    );
    if (fetched.length > 0) {
      io.out(`A missing package was put back; run ${command} restart so the core sees it.\n`);
    }
    await openHub(io, ctx, host, paths, flags.noOpen, command);
    return Exit.ok;
  }

  // 2. Ports.
  let ports: PortChoice;
  try {
    ports = await choosePorts(ctx, paths, host);
  } catch (error) {
    io.err(`agent-hub setup: ports: ${error instanceof Error ? error.message : String(error)}\n`);
    io.err("agent-hub setup: nothing changed.\n");
    return Exit.error;
  }
  if (!ports.ok) {
    io.err(`agent-hub setup: ${ports.line}\nagent-hub setup: nothing changed.\n`);
    return Exit.error;
  }
  for (const line of ports.lines) io.out(`${line}\n`);

  // 3. `current`, then the ordinary install (its plan and its question stay).
  const current = join(root, "current");
  if (before === null && existsSync(current)) {
    io.err(
      `agent-hub setup: ${current} exists and does not point into versions/; move it away first.\nagent-hub setup: nothing changed.\n`,
    );
    return Exit.error;
  }
  // The database that is there must open with this version: a copy goes through this version's
  // own `core --check-store` before anything is pointed at it.
  const db = join(paths.stateDir, "hub.db");
  if (existsSync(db)) {
    const copy = join(paths.backupDir, `hub-setup-check-${layout.version}.db`);
    let problem: string | null = null;
    const hadBackupDir = existsSync(paths.backupDir);
    try {
      await copyStore(db, copy);
      const checked = await (ctx.updateParts?.checkStore
        ? ctx.updateParts.checkStore(layout.version, copy)
        : checkStoreOf(ctx, layout.version, copy));
      if ("code" in checked) problem = checked.code;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    } finally {
      rmSync(copy, { force: true });
      if (!hadBackupDir) rmSync(paths.backupDir, { recursive: true, force: true });
    }
    if (problem !== null) {
      io.err(
        `agent-hub setup: the database in ${paths.stateDir} cannot be opened by version ${layout.version} (${problem}); it is probably newer than this version. Use the newer agent-hub, or restore an older copy from ${paths.backupDir}.\nagent-hub setup: nothing changed.\n`,
      );
      return Exit.error;
    }
  }
  try {
    switchCurrent(root, layout.version);
  } catch (error) {
    io.err(
      `agent-hub setup: cannot point ${current} at version ${layout.version}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return Exit.error;
  }
  io.out(`${current} now points to version ${layout.version}; running the install.\n`);
  let code: Exit = Exit.error;
  const progress = { wrote: false };
  try {
    code = await installCommand(flags.yes ? ["--yes"] : [], io, ctx, progress);
  } catch (error) {
    io.err(
      `agent-hub setup: install failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
  if (code !== Exit.ok) {
    if (!progress.wrote) {
      putBack(io, root, before, current);
      io.err("agent-hub setup: not finished. Nothing was changed by the install.\n");
      return code;
    }
    // Install wrote already: the service definition, the MCP entry and the link name `current`,
    // so `current` stays on this version (putting it back would leave them pointing nowhere).
    await tryStartAgain(io, ctx, paths);
    io.err(
      `agent-hub setup: not finished. ${current} stays on version ${layout.version}, because what install wrote already names it. What install changed, it said above; run the same command again (agent-hub setup) to finish.\n`,
    );
    return code;
  }

  // 4. Where the hub runs, and the browser.
  const config = readInstallConfig(ctx, paths);
  io.out(`agent-hub ${layout.version} runs at http://localhost:${config.apiPort}.\n`);
  if (command !== "agent-hub") {
    io.out(
      `${paths.linkDir} is not on your PATH, so "agent-hub" is not found yet. Use the full command: ${paths.link}\n`,
    );
  }
  await openHub(io, ctx, host, paths, flags.noOpen, command);
  return Exit.ok;
}
