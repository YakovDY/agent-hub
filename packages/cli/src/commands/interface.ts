/**
 * `agent-hub interface show | set <folder> | reset` (FB-106): the folder of one's own interface,
 * which the core serves at `/own/` without sign-in. Only `interfaceDir` of `config.json` is
 * written, atomically, keeping every other key; the core reads it at start. There is no API for
 * it on purpose: setting it needs the computer itself.
 */
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  checkInterfaceFolder,
  INTERFACE_DIR_KEY,
  parseInterfaceDir,
} from "@agent-hub/platform/interface-folder";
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

const USAGE = "usage: agent-hub interface [show] | set <folder> | reset\n";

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
          ? "State:   not set. To set one: agent-hub interface set <folder>"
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
  if (readInterfaceDir(paths) === undefined || !writeSetting(paths.config, null)) {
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
