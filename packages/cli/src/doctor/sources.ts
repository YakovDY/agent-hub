/**
 * Doctor's live sources the CLI owns (story 1.11; FB-49 P10): the core's census and status over
 * `admin.sock`, and the service install facts (`launchctl print`, the plist's node path,
 * `/api/meta`), read only when `install-manifest.json` is a valid manifest (an installed home).
 * The plugins' own sources live in their setup modules.
 */
import { existsSync, readFileSync } from "node:fs";
import { AdminCensus, AdminStatus } from "@agent-hub/contract";
import { AdminResponseError, adminRequest, CoreUnreachableError } from "../admin-client.ts";
import type { InstallConfig, InstallContext, InstallPaths } from "../install/context.ts";
import { launchctl, serviceTarget } from "../install/launchd.ts";
import { readManifest } from "../install/manifest.ts";
import { fetchMeta } from "../install/preflight.ts";
import type { ServiceFacts } from "./checks.ts";

export type CensusRead =
  | { ok: true; census: AdminCensus }
  | { ok: false; problem: string; unreachable: boolean };

/** `GET /admin/v1/census` over `admin.sock` (the SDK read inside may take up to 5 s). */
export async function readCensus(socketPath: string): Promise<CensusRead> {
  try {
    const body = await adminRequest("GET", "/admin/v1/census", { socketPath, timeoutMs: 10_000 });
    const parsed = AdminCensus.safeParse(body);
    if (!parsed.success) {
      return {
        ok: false,
        problem: "the census answer does not match AdminCensus",
        unreachable: false,
      };
    }
    return { ok: true, census: parsed.data };
  } catch (error) {
    if (error instanceof AdminResponseError) {
      return { ok: false, problem: `the census answered ${error.status}`, unreachable: false };
    }
    // CoreUnreachableError, or a socket error such as a path too long to connect to.
    const code =
      error instanceof CoreUnreachableError
        ? error.code
        : String((error as NodeJS.ErrnoException | null)?.code ?? "error");
    return { ok: false, problem: `not reachable over admin.sock (${code})`, unreachable: true };
  }
}

/** `GET /admin/v1/status` over `admin.sock`, or null when the core does not answer. */
export async function readStatus(socketPath: string): Promise<AdminStatus | null> {
  try {
    const body = await adminRequest("GET", "/admin/v1/status", { socketPath, timeoutMs: 5000 });
    const parsed = AdminStatus.safeParse(body);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The first `<string>` of the plist's `ProgramArguments` (the node path), unescaped. */
export function plistNodePath(plist: string): string | null {
  const match = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(plist);
  if (!match?.[1]) return null;
  return match[1]
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/**
 * The service install facts, or null when `install-manifest.json` is missing or invalid: then
 * `launchctl` is never called.
 */
export async function readServiceFacts(
  ctx: InstallContext,
  paths: InstallPaths,
  config: InstallConfig,
): Promise<ServiceFacts | null> {
  if (readManifest(paths.manifest) === null) return null;
  let nodePathExists: boolean | null = null;
  try {
    const node = plistNodePath(readFileSync(paths.plist, "utf8"));
    nodePathExists = node === null ? null : existsSync(node);
  } catch {
    nodePathExists = null;
  }
  const [printed, meta] = await Promise.all([
    launchctl(ctx, ["print", serviceTarget(ctx)]),
    fetchMeta(config.apiPort),
  ]);
  return { launchctlPrintOk: printed.ok, nodePathExists, metaOk: meta !== null };
}
