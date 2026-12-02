/**
 * Doctor's live sources (story 1.11): `claude --version`, `claude agents --json`, the core's
 * census over `admin.sock`, and the install facts. The raw `agents --json` output lists every
 * session on the Mac: it stays in memory and is dropped once its key names and `kind`/`status`
 * values are taken. `settings.json` is read and `launchctl print` is called only when
 * `install-manifest.json` is a valid manifest (an installed home).
 */
import { execFile } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { AdminCensus } from "@agent-hub/contract";
import { AdminResponseError, adminRequest, CoreUnreachableError } from "../admin-client.ts";
import type { InstallConfig, InstallContext, InstallPaths } from "../install/context.ts";
import { launchctl, serviceTarget } from "../install/launchd.ts";
import { readManifest } from "../install/manifest.ts";
import { fetchMeta } from "../install/preflight.ts";
import type { EventEntry } from "../install/settings-block.ts";
import {
  type AgentsRead,
  blockProblems,
  type EventFields,
  type InstallFacts,
  parseVersion,
  rowCensusOf,
  type SupportedVersions,
} from "./checks.ts";

/** `agents --json` stdout above this is not read (the poller's bound). */
const AGENTS_MAX_BUFFER = 16 * 1024 * 1024;

/** The baseline could not be read: doctor itself cannot run (exit 2). */
export class BaselineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaselineError";
  }
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** `supported-versions.json`: `{"claude": [...], "swttch": [...]}`. */
export function readSupportedVersions(path: string): SupportedVersions {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new BaselineError("supported-versions.json cannot be read");
  }
  const value = raw as Record<string, unknown> | null;
  if (!value || !isStringList(value.claude) || !isStringList(value.swttch)) {
    throw new BaselineError("supported-versions.json must hold claude and swttch version lists");
  }
  return { claude: value.claude, swttch: value.swttch };
}

/** `events.json` entries with their `requiredFields`. */
export function readEventFields(path: string): EventFields[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new BaselineError("events.json cannot be read");
  }
  const events = (raw as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) throw new BaselineError("events.json has no events list");
  return events.map((entry: unknown) => {
    const e = entry as Record<string, unknown> | null;
    if (!e || typeof e.event !== "string" || !isStringList(e.requiredFields)) {
      throw new BaselineError("events.json has an entry without event or requiredFields");
    }
    return { event: e.event, requiredFields: e.requiredFields };
  });
}

function run(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: true; stdout: string } | { ok: false; code: string }> {
  return new Promise((done) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: AGENTS_MAX_BUFFER, windowsHide: true },
      (error, stdout) => {
        if (!error) {
          done({ ok: true, stdout: String(stdout) });
          return;
        }
        const failure = error as NodeJS.ErrnoException & { killed?: boolean };
        done({ ok: false, code: failure.killed ? "timeout" : String(failure.code ?? "error") });
      },
    );
  });
}

/** `claudeBin --version` → `2.1.333`, or null. */
export async function claudeVersion(claudeBin: string | null): Promise<string | null> {
  if (claudeBin === null) return null;
  const result = await run(claudeBin, ["--version"], 5000);
  return result.ok ? parseVersion(result.stdout) : null;
}

/** Key sets and enum values of the items of `agents --json` stdout, or its problem. */
export function agentsReadOf(stdout: string): AgentsRead {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return { ok: false, problem: "agents --json output is not JSON" };
  }
  if (!Array.isArray(raw)) return { ok: false, problem: "agents --json output is not an array" };
  return { ok: true, census: rowCensusOf(raw) };
}

/** One `claudeBin agents --json`; only names and enum values leave this function. */
export async function readAgents(claudeBin: string | null): Promise<AgentsRead> {
  if (claudeBin === null) return { ok: false, problem: "claude not found (set claudeBin)" };
  const result = await run(claudeBin, ["agents", "--json"], 10_000);
  if (!result.ok) return { ok: false, problem: `claude agents --json failed (${result.code})` };
  return agentsReadOf(result.stdout);
}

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

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The install facts, or null when `install-manifest.json` is missing or invalid: then
 * `settings.json` is never opened and `launchctl` never called.
 */
export async function readInstallFacts(
  ctx: InstallContext,
  paths: InstallPaths,
  config: InstallConfig,
  events: readonly EventEntry[],
): Promise<InstallFacts | null> {
  if (readManifest(paths.manifest) === null) return null;
  let problems: string[];
  try {
    const settings: unknown = JSON.parse(readFileSync(paths.settings, "utf8"));
    problems = blockProblems(settings, events, paths.shim, paths.stateDir);
  } catch {
    problems = ["settings.json cannot be read"];
  }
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
  return {
    blockProblems: problems,
    launchctlPrintOk: printed.ok,
    nodePathExists,
    metaOk: meta !== null,
    shimExecutable: isExecutable(paths.shim),
  };
}
