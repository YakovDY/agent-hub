/**
 * The CLI's seam to the ServiceManager (FB-82 X9): builds the manager from the context, the
 * paths and the manifest, and waits for the core's `/api/meta` after a (re)start.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Meta } from "@agent-hub/contract";
import {
  detectServiceKind,
  type ServiceDeps,
  type ServiceKind,
  type ServiceManager,
  type ServiceSpec,
  serviceManager,
} from "@agent-hub/platform/service";
import { adminSocketPath, requestShutdown } from "../admin-client.ts";
import { writeAtomic } from "./atomic.ts";
import {
  hostPlatform,
  type InstallConfig,
  type InstallContext,
  type InstallPaths,
  installPaths,
} from "./context.ts";
import type { InstallManifest } from "./manifest.ts";
import { fetchMeta } from "./preflight.ts";
import { runtimeLayout } from "./runtime-node.ts";

function depsOf(ctx: InstallContext, paths: InstallPaths, manifest: InstallManifest | null) {
  const recorded = manifest?.service ?? null;
  const deps: ServiceDeps = {
    env: ctx.env,
    homeDir: paths.userHome,
    stateDir: paths.stateDir,
    uid: ctx.uid,
    launchctl: ctx.launchctl,
    writeFile: writeAtomic,
    requestShutdown: () => requestShutdown({ socketPath: adminSocketPath(ctx.env) }),
    ...ctx.service,
  };
  return { deps, recorded };
}

/**
 * The manager for this home: the kind the manifest recorded, else the one this host detects.
 * Only launchd computes its path from `HOME`; the others use the recorded path.
 */
export async function buildService(
  ctx: InstallContext,
  paths: InstallPaths,
  manifest: InstallManifest | null,
): Promise<ServiceManager> {
  const { deps, recorded } = depsOf(ctx, paths, manifest);
  const kind: ServiceKind = recorded?.kind ?? (await detectServiceKind(deps));
  const sameKind = recorded !== null && recorded.kind === kind;
  return serviceManager(kind, {
    ...deps,
    recordedPath: sameKind && kind !== "launchd" ? recorded.path : null,
    recordedLabel: sameKind && kind !== "launchd" ? (manifest?.label ?? null) : null,
  });
}

export function serviceLogs(
  paths: InstallPaths,
  kind: ServiceKind,
): { outLog: string; errLog: string } {
  return kind === "launchd"
    ? { outLog: paths.launchdOutLog, errLog: paths.launchdErrLog }
    : { outLog: paths.serviceOutLog, errLog: paths.serviceErrLog };
}

export function serviceSpec(
  ctx: InstallContext,
  paths: InstallPaths,
  config: InstallConfig | null,
  pathBin: string | null,
  kind: ServiceKind,
): ServiceSpec {
  return {
    // FB-118: only the service definition names the copy; hooks and the link keep `nodePath`.
    nodePath: runtimeLayout(ctx, kind)?.runtimeNode ?? ctx.nodePath,
    coreMain: ctx.coreMain,
    stateDir: paths.stateDir,
    pathBin,
    portOffset: config?.portOffset ?? 0,
    ...serviceLogs(paths, kind),
  };
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Polls `GET /api/meta` until a valid `Meta` answers or `timeoutMs` passes. */
export async function waitForMeta(apiPort: number, timeoutMs: number): Promise<Meta | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) return null;
    const meta = await fetchMeta(apiPort, Math.min(1000, left));
    if (meta) return meta;
    await sleep(Math.min(200, Math.max(0, deadline - Date.now())));
  }
}

/** The newest `core-YYYY-MM-DD.jsonl` in `logsDir`, else the pattern of their names. */
function newestCoreLog(logsDir: string): string {
  let names: string[] = [];
  try {
    names = readdirSync(logsDir);
  } catch {
    // no logs folder yet
  }
  const newest = names
    .filter((name) => /^core-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
    .sort()
    .at(-1);
  return join(logsDir, newest ?? "core-*.jsonl");
}

/** What install and restart print when `/api/meta` did not answer in time. */
export async function noAnswerText(
  ctx: InstallContext,
  paths: InstallPaths,
  service: ServiceManager,
  apiPort: number,
): Promise<string> {
  const { errLog } = serviceLogs(paths, service.kind);
  const failed =
    `the core did not answer http://127.0.0.1:${apiPort}/api/meta ` +
    `within ${Math.round(ctx.metaTimeoutMs / 1000)} s.`;
  if ((await service.status()).running !== true) return `${failed} Read ${errLog}.`;
  return (
    `${failed} The service reports running: the core is still starting or not answering. ` +
    `Read the service log ${errLog} and the core log ${newestCoreLog(paths.logsDir)}.`
  );
}

/** The restart commands to print: `agent-hub restart`, then launchd's own (macOS only). */
export async function restartCommands(ctx: InstallContext): Promise<string[]> {
  if (hostPlatform(ctx) !== "darwin") return ["agent-hub restart"];
  const service = await buildService(ctx, installPaths(ctx), null);
  return ["agent-hub restart", ...(service.restartHint === null ? [] : [service.restartHint])];
}
