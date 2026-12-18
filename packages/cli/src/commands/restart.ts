/**
 * `agent-hub restart` (FB-82 X9): restarts the core through the service the install recorded, on
 * every OS, then waits for `/api/meta` like install does. Session hosts keep running.
 */
import {
  InstallConfigError,
  type InstallContext,
  installPaths,
  readInstallConfig,
} from "../install/context.ts";
import { readManifest } from "../install/manifest.ts";
import { buildService, serviceLogs, waitForMeta } from "../install/service.ts";
import { Exit, type Io } from "../io.ts";

export async function restartCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  if (args.length > 0) {
    io.err("agent-hub restart: takes no arguments.\n");
    return Exit.usage;
  }
  const paths = installPaths(ctx);
  const manifest = readManifest(paths.manifest);
  if (manifest === null) {
    io.err("agent-hub restart: agent-hub is not installed in this home; run agent-hub install.\n");
    return Exit.error;
  }
  let apiPort: number;
  try {
    // The core runs with the offset the service was installed with, not this shell's.
    const offset = manifest.service.portOffset;
    const configCtx =
      offset === undefined
        ? ctx
        : { ...ctx, env: { ...ctx.env, AGENT_HUB_PORT_OFFSET: String(offset) } };
    ({ apiPort } = readInstallConfig(configCtx, paths));
  } catch (error) {
    if (!(error instanceof InstallConfigError)) throw error;
    io.err(`agent-hub restart: ${error.message}.\n`);
    return Exit.error;
  }
  const service = await buildService(ctx, paths, manifest);
  const { errLog } = serviceLogs(paths, service.kind);
  const restarted = await service.restart();
  if (!restarted.ok) {
    io.err(
      `agent-hub restart: ${restarted.action} failed (${restarted.code})` +
        `${restarted.stderr ? `: ${restarted.stderr}` : ""}. Read ${errLog}.\n`,
    );
    return Exit.error;
  }
  const meta = await waitForMeta(apiPort, ctx.metaTimeoutMs);
  if (!meta) {
    io.err(
      `agent-hub restart: the core did not answer http://127.0.0.1:${apiPort}/api/meta ` +
        `within ${Math.round(ctx.metaTimeoutMs / 1000)} s. Read ${errLog}.\n`,
    );
    return Exit.error;
  }
  io.out(`agent-hub core ${meta.coreVersion} restarted at http://localhost:${apiPort}.\n`);
  return Exit.ok;
}
