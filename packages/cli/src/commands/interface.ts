/**
 * `agent-hub interface show | set <folder> | reset | create <folder> | try <folder>` (FB-106): the folder of
 * one's own interface, which the core serves at `/own/` without sign-in. Only `interfaceDir` of
 * `config.json` is written, atomically, keeping every other key; the core reads it at start. There
 * is no API for it on purpose: setting it needs the computer itself. `create` only copies the start
 * kit that was built with this install; it needs no network and writes over nothing. `try` is in
 * `interface-try.ts`.
 */
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  checkInterfaceFolder,
  checkNewInterfaceFolder,
  INTERFACE_DIR_KEY,
  parseInterfaceDir,
} from "@agent-hub/platform/interface-folder";
import type { Layout } from "@agent-hub/platform/layout";
import { createPaths } from "@agent-hub/platform/paths";
import { editAtomically } from "../install/atomic.ts";
import {
  type InstallContext,
  type InstallPaths,
  installPaths,
  interfaceGuards,
  readInstallConfig,
  readInterfaceDir,
  readRemoteOrigin,
} from "../install/context.ts";
import { readManifest } from "../install/manifest.ts";
import { restartCommands } from "../install/service.ts";
import { Exit, type Io } from "../io.ts";
import { isTryPort, tryInterface } from "./interface-try.ts";

const USAGE =
  "usage: agent-hub interface [show] | set <folder> | reset | create <folder> | " +
  "try <folder> [--port <n>]\n";

export const INTERFACE_WARNING =
  "Whoever can write to this folder, agents included, acts in the hub with your rights.";

export async function interfaceCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  const [sub = "show", folder, ...extra] = args;
  const paths = installPaths(ctx);
  try {
    if (sub === "show" && folder === undefined) return show(io, ctx, paths);
    if (sub === "set" && folder !== undefined && folder !== "" && extra.length === 0) {
      return await set(folder, io, ctx, paths);
    }
    if (sub === "reset" && folder === undefined) return await reset(io, ctx, paths);
    if (sub === "create" && folder !== undefined && folder !== "" && extra.length === 0) {
      return create(folder, io, ctx);
    }
    if (sub === "try" && folder !== undefined && folder !== "") {
      const port = extra.length === 0 ? null : Number(extra[1]);
      if (extra.length === 0 || (extra.length === 2 && extra[0] === "--port" && isTryPort(port))) {
        return await tryInterface(folder, port, io, ctx);
      }
    }
  } catch (error) {
    io.err(`agent-hub interface ${sub}: ${error instanceof Error ? error.message : error}\n`);
    return Exit.error;
  }
  io.err(`agent-hub interface: ${USAGE}`);
  return Exit.usage;
}

/** The local address, with the offset the service was installed with when there is one. */
function localOrigin(ctx: InstallContext, paths: InstallPaths): string {
  const offset = readManifest(paths.manifest)?.service.portOffset;
  const configCtx =
    offset === undefined
      ? ctx
      : { ...ctx, env: { ...ctx.env, AGENT_HUB_PORT_OFFSET: String(offset) } };
  return `http://localhost:${readInstallConfig(configCtx, paths).apiPort}`;
}

function show(io: Io, ctx: InstallContext, paths: InstallPaths): Exit {
  const local = localOrigin(ctx, paths);
  const raw = readInterfaceDir(paths);
  const value = parseInterfaceDir(raw, { env: ctx.env });
  const remote = readRemoteOrigin(paths);
  const origins = remote === null ? [local] : [local, remote];
  const check = value.dir === null ? null : checkInterfaceFolder(value.dir, interfaceGuards(ctx));
  const problem = value.problem ?? (check?.ok === false ? check.problem : null);
  io.out(
    [
      value.dir === null
        ? value.problem === null
          ? "Folder:  none (the standard interface)"
          : `Folder:  none: ${INTERFACE_DIR_KEY} in ${paths.config} is not usable`
        : `Folder:  ${value.dir}`,
      problem !== null
        ? `State:   not usable: ${problem}. The standard interface is shown.`
        : value.dir === null
          ? "State:   not set. To set one: agent-hub interface set <folder> (create <folder> " +
            "writes a start)"
          : "State:   usable (a change of the setting needs a restart of the core)",
      ...origins.map((origin) => `Address: ${origin}/own/`),
      ...origins.map((origin) => `Back:    ${origin}/?ui=standard (the standard interface)`),
      "         or for good: agent-hub interface reset",
      "",
    ].join("\n"),
  );
  return Exit.ok;
}

/** Writes or removes the key; false when `config.json` already says so. */
function writeSetting(config: string, dir: string | null): boolean {
  const outcome = editAtomically(config, (before) => {
    let current: Record<string, unknown> = {};
    if (before.bytes !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(before.bytes.toString("utf8"));
      } catch {
        throw new Error(`${config} is not valid JSON; it was not changed`);
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error(`${config} must hold a JSON object; it was not changed`);
      }
      current = parsed as Record<string, unknown>;
    }
    const { [INTERFACE_DIR_KEY]: old, ...rest } = current;
    if (dir === null ? !Object.hasOwn(current, INTERFACE_DIR_KEY) : old === dir) return null;
    const next = dir === null ? rest : { ...current, [INTERFACE_DIR_KEY]: dir };
    return { write: Buffer.from(`${JSON.stringify(next, null, 2)}\n`) };
  });
  return outcome.result !== null;
}

async function restartSteps(ctx: InstallContext): Promise<string[]> {
  return [
    "The core reads its config at start. Restart it to apply the change (agents keep running):",
    ...(await restartCommands(ctx)).map((command) => `  ${command}`),
  ];
}

/** Where the start kit is: beside `node_modules` in a bundle, in the client's build otherwise. */
export function kitFolder(layout: Layout): string {
  return layout.kind === "bundle"
    ? join(layout.root, "interface-kit")
    : join(layout.root, "packages", "client", "dist", "kit");
}

/** Copies a tree of plain files; a file that is there already is an error, never written over. */
function copyNew(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    if (entry.isDirectory()) copyNew(source, join(to, entry.name));
    else copyFileSync(source, join(to, entry.name), constants.COPYFILE_EXCL);
  }
}

function create(folder: string, io: Io, ctx: InstallContext): Exit {
  const dir = resolve(createPaths({ env: ctx.env }).expandHome(folder));
  const check = checkNewInterfaceFolder(dir, interfaceGuards(ctx));
  if (!check.ok) {
    io.err(
      `agent-hub interface create: ${dir}: ${check.problem}.\n` +
        "Give a new or empty folder of its own. Nothing was written.\n",
    );
    return Exit.error;
  }
  const kit = kitFolder(ctx.layout);
  if (!existsSync(join(kit, "site", "index.html"))) {
    const how =
      ctx.layout.kind === "bundle"
        ? "Reinstall or update the hub."
        : "Build it first: npm run build.";
    io.err(`agent-hub interface create: there is no start kit at ${kit}. ${how}\n`);
    return Exit.error;
  }
  copyNew(kit, check.root);
  io.out(
    [
      `The start of your own interface is in ${dir}; read its README.md.`,
      "To show it, run:",
      `  agent-hub interface set "${join(dir, "site")}"`,
      "To try it first with invented agents:",
      `  agent-hub interface try "${join(dir, "site")}"`,
      "",
    ].join("\n"),
  );
  return Exit.ok;
}

async function set(
  folder: string,
  io: Io,
  ctx: InstallContext,
  paths: InstallPaths,
): Promise<Exit> {
  const dir = resolve(createPaths({ env: ctx.env }).expandHome(folder));
  const check = checkInterfaceFolder(dir, interfaceGuards(ctx));
  if (!check.ok) {
    io.err(
      `agent-hub interface set: ${dir}: ${check.problem}.\n` +
        "Give a folder of its own that holds only the built interface, with index.html in it. " +
        "Nothing was changed.\n",
    );
    return Exit.error;
  }
  const local = localOrigin(ctx, paths);
  mkdirSync(dirname(paths.config), { recursive: true, mode: 0o700 });
  writeSetting(paths.config, dir);
  io.out(
    [
      `${INTERFACE_DIR_KEY} is ${dir} in ${paths.config}.`,
      INTERFACE_WARNING,
      ...(await restartSteps(ctx)),
      `Then open ${local}/ ; the standard interface stays at ${local}/?ui=standard`,
      "",
    ].join("\n"),
  );
  return Exit.ok;
}

async function reset(io: Io, ctx: InstallContext, paths: InstallPaths): Promise<Exit> {
  if (!writeSetting(paths.config, null)) {
    io.out(`No ${INTERFACE_DIR_KEY} is set; nothing was changed.\n`);
    return Exit.ok;
  }
  io.out(
    [
      `${INTERFACE_DIR_KEY} is removed from ${paths.config}.`,
      ...(await restartSteps(ctx)),
      "",
    ].join("\n"),
  );
  return Exit.ok;
}
