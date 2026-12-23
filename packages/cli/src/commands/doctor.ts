/**
 * `agent-hub doctor [--json] [--fixture <dir>]` (story 1.11; R9; AD-35): compares the signals
 * each connected plugin relies on (Claude: Claude Code and Swttch versions, `agents --json`
 * rows, hook fields, Swttch actions, SDK `listSessions` keys) and the install with the baseline.
 * The plugin's checks come from its setup module (`diagnose`); the CLI adds the service,
 * push-delivery and remote checks (FB-49 P10).
 *
 * Exit codes: 0 no `fail` (warnings and skips allowed), 1 any `fail` (drift), 2 doctor itself
 * cannot run (usage, an unreadable baseline, an unusable fixture dir, an unexpected throw).
 * Output holds names only (fields, keys, enum values, actions, versions).
 */

import { join } from "node:path";
import { isSetupCannotRun, SetupCannotRunError } from "@agent-hub/contract/provider/setup";
import { winAcl } from "@agent-hub/platform/acl";
import { system32 } from "@agent-hub/platform/os";
import type { ServiceKind } from "@agent-hub/platform/service";
import { inWsl } from "@agent-hub/platform/tailscale";
import { aclCheck } from "../doctor/acl.ts";
import { interfaceChecks, pushDeliveryCheck, serviceChecks, skipped } from "../doctor/checks.ts";
import { machineChecks } from "../doctor/machines.ts";
import {
  findTailscale,
  REMOTE_IDS,
  type RemoteExec,
  type RemoteRole,
  remoteChecks,
  remoteExec,
} from "../doctor/remote.ts";
import { buildReport, type Check, type DoctorReport, formatReport } from "../doctor/report.ts";
import { readCensus, readServiceFacts, readServiceKind, readStatus } from "../doctor/sources.ts";
import {
  hostPlatform,
  InstallConfigError,
  type InstallContext,
  installPaths,
  interfaceGuards,
  readInstallConfig,
  readInterfaceDir,
  readRemoteOrigin,
} from "../install/context.ts";
import { readManifest } from "../install/manifest.ts";
import { type ConnectedSetups, connectedSetups, setupContext } from "../install/providers.ts";
import { Exit, type Io } from "../io.ts";

export const DOCTOR_USAGE = `Usage: agent-hub doctor [--json] [--fixture <dir>]

  --json            print the report as JSON
  --fixture <dir>   check recorded files instead of live sources
`;

interface DoctorFlags {
  json: boolean;
  fixture: string | null;
}

/** The service kind whose words the checks use; macOS is launchd without asking anything. */
async function serviceKindFor(ctx: InstallContext): Promise<ServiceKind> {
  return hostPlatform(ctx) === "darwin" ? "launchd" : readServiceKind(ctx, installPaths(ctx));
}

function parseFlags(args: readonly string[]): DoctorFlags | string {
  const flags: DoctorFlags = { json: false, fixture: null };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--json") flags.json = true;
    else if (arg === "--fixture") {
      const dir = args[i + 1];
      if (dir === undefined || dir.length === 0 || dir.startsWith("--")) {
        return "--fixture needs a directory";
      }
      flags.fixture = dir;
      i += 1;
    } else return `unknown option "${arg}"`;
  }
  return flags;
}

/** Every connected plugin's setup with its context; a package whose setup cannot load stops doctor. */
async function doctorRuns(ctx: InstallContext, fixture = false) {
  const paths = installPaths(ctx);
  // Fixture mode reads only the fixture dir: the default providers, whatever the home's config.
  const connected: ConnectedSetups = await connectedSetups(
    paths,
    undefined,
    [],
    fixture ? {} : undefined,
  );
  const failure = connected.failures[0];
  if (failure) throw new SetupCannotRunError(failure.message);
  const manifest = readManifest(paths.manifest);
  return connected.setups.map((loaded) => ({
    setup: loaded.setup,
    context: setupContext(ctx, paths, loaded.setup, connected.config, manifest?.record ?? null),
  }));
}

/**
 * The plugins' checks and the CLI's own, in the historical report order: the first setup's
 * `reportLayout` ranks the ids it names; any other id keeps its place after them.
 */
function ordered(checks: readonly Check[], layout: readonly string[]): Check[] {
  const rank = (check: Check) => {
    const at = layout.indexOf(check.id);
    return at === -1 ? layout.length : at;
  };
  return checks
    .map((check, n) => ({ check, n }))
    .sort((a, b) => rank(a.check) - rank(b.check) || a.n - b.n)
    .map(({ check }) => check);
}

async function fixtureReport(ctx: InstallContext, dir: string): Promise<DoctorReport> {
  const runs = await doctorRuns(ctx, true);
  const checks: Check[] = [];
  for (const run of runs) {
    checks.push(...(await run.setup.diagnose(run.context, { mode: "fixture", fixtureDir: dir })));
  }
  checks.push(
    skipped("push.delivery", "fixture mode"),
    ...serviceChecks("skip", await serviceKindFor(ctx)),
    ...(hostPlatform(ctx) === "win32" ? [skipped("install.acl", "fixture mode")] : []),
  );
  return buildReport("fixture", [
    ...ordered(checks, runs[0]?.setup.reportLayout ?? []),
    ...REMOTE_IDS.map((id) => skipped(id, "fixture mode")),
  ]);
}

async function liveReport(ctx: InstallContext): Promise<DoctorReport> {
  const paths = installPaths(ctx);
  const config = readInstallConfig(ctx, paths);
  const runs = await doctorRuns(ctx);
  const socketPath = join(paths.stateDir, "admin.sock");
  const [census, status, service] = await Promise.all([
    readCensus(socketPath),
    readStatus(socketPath),
    readServiceFacts(ctx, paths, config),
  ]);
  const checks: Check[] = (
    await Promise.all(
      runs.map((run) => run.setup.diagnose(run.context, { mode: "live", census, status })),
    )
  ).flat();
  const os = hostPlatform(ctx);
  checks.push(
    census.ok ? pushDeliveryCheck(status?.health) : skipped("push.delivery", "core not reachable"),
    ...serviceChecks(service, await serviceKindFor(ctx)),
    // Windows only: POSIX modes are set by the installer and the core, and not part of this report.
    ...(os === "win32" ? [aclCheck(ctx.acl ?? winAcl, paths)] : []),
    ...interfaceChecks(readInterfaceDir(paths), interfaceGuards(ctx), ctx.env),
    ...machineChecks(status?.machines, paths.stateDir, os, ctx.acl ?? winAcl),
  );
  const tailscaleBin = findTailscale(ctx);
  const tools: Record<RemoteRole, string> = {
    tailscale: tailscaleBin ?? "",
    lsof: ctx.lsof,
    netstat: ctx.netstat ?? system32("netstat.exe", ctx.env),
  };
  const exec: RemoteExec = (role, args) => remoteExec(role, tools[role], args);
  return buildReport("live", [
    ...ordered(checks, runs[0]?.setup.reportLayout ?? []),
    ...(await remoteChecks({
      tailscaleBin,
      exec,
      apiPort: status?.ports.api ?? config.apiPort,
      hookPort: status?.ports.hook ?? config.hookPort,
      corePid: status?.pid ?? null,
      ...(status?.apiIpv6 ? { apiIpv6: status.apiIpv6 } : {}),
      remoteOrigin: readRemoteOrigin(paths),
      projectNames: census.ok ? (census.census.projectNames ?? []) : [],
      platform: os,
      wsl: inWsl({
        platform: os,
        ...((ctx.tailscaleFinder?.release ?? ctx.service?.release)
          ? { release: ctx.tailscaleFinder?.release ?? ctx.service?.release }
          : {}),
      }),
    })),
  ]);
}

export async function doctorCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  const flags = parseFlags(args);
  if (typeof flags === "string") {
    io.err(`agent-hub doctor: ${flags}.\n${DOCTOR_USAGE}`);
    return Exit.usage;
  }
  let report: DoctorReport;
  try {
    report =
      flags.fixture === null ? await liveReport(ctx) : await fixtureReport(ctx, flags.fixture);
  } catch (error) {
    if (isSetupCannotRun(error) || error instanceof InstallConfigError) {
      // Names only: a config path in the message is cut to its file name.
      const message = error.message.split(installPaths(ctx).config).join("config.json");
      io.err(`agent-hub doctor: cannot run: ${message}.\n`);
    } else {
      const name = error instanceof Error ? error.name : "unknown";
      io.err(`agent-hub doctor: failed unexpectedly (${name}).\n`);
    }
    return Exit.usage;
  }
  io.out(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
  return report.exitCode === 0 ? Exit.ok : Exit.error;
}
