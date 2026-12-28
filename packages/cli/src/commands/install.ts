/**
 * `agent-hub install [--dry-run] [--yes] [--rotate-token]` (story 1.6; R4, R8; AD-28), run by
 * the user: preflight → plan → confirm → state dir → the connected plugins' setup (Claude: the
 * hook block, token, shim and MCP server) → plist → launchctl → meta wait. Output and files
 * hold paths, event names and hashes only.
 *
 * FB-49 P10 (AD-115): everything Claude-specific lives in `@agent-hub/provider-claude/setup`;
 * this file keeps the generic shell and calls the setup of every connected provider package.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SetupFlags, SetupPlan } from "@agent-hub/contract/provider/setup";
import { explicitProviderConfig } from "@agent-hub/core/internal/config-defaults";
import { bundleNodeRelative, currentProblem, readCurrent } from "@agent-hub/platform/layout";
import type { ServiceManager, ServiceSpec } from "@agent-hub/platform/service";
import { secureStateAcl } from "../install/acl.ts";
import { writeAtomic } from "../install/atomic.ts";
import {
  hostPlatform,
  type InstallConfig,
  type InstallContext,
  type InstallPaths,
  installPaths,
} from "../install/context.ts";
import { linkPlanLine, makeLink } from "../install/link.ts";
import { GENERIC_MANIFEST_KEYS, readBundleSettings, readManifest } from "../install/manifest.ts";
import { preflight, type SetupRun, servicePathBin } from "../install/preflight.ts";
import { connectedSetups, setupContext } from "../install/providers.ts";
import { placeRuntimeNode, runtimeLayout } from "../install/runtime-node.ts";
import { buildService, noAnswerText, serviceSpec, waitForMeta } from "../install/service.ts";
import { Exit, type Io } from "../io.ts";

export const INSTALL_USAGE = `Usage: agent-hub install [--dry-run] [--yes] [--rotate-token]

  --dry-run       print the plan and change nothing
  --yes           apply without asking
  --rotate-token  replace the hook token
`;

interface InstallFlags {
  dryRun: boolean;
  yes: boolean;
  rotateToken: boolean;
  noWait: boolean;
}

function parseFlags(args: readonly string[]): InstallFlags | string {
  const flags: InstallFlags = { dryRun: false, yes: false, rotateToken: false, noWait: false };
  for (const arg of args) {
    if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--rotate-token") flags.rotateToken = true;
    // Not in the help: an update run starts the service itself and watches it for minutes, so
    // the install must not give up after its own shorter wait for /api/meta.
    else if (arg === "--no-wait") flags.noWait = true;
    else return arg;
  }
  return flags;
}

function cliVersion(ctx: InstallContext): string {
  if (ctx.layout.kind === "bundle") return ctx.layout.version;
  try {
    const pkg = JSON.parse(readFileSync(join(ctx.packagesDir, "cli", "package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof pkg.version === "string" ? pkg.version : "unknown";
  } catch {
    return "unknown";
  }
}

function planText(
  ctx: InstallContext,
  paths: InstallPaths,
  config: InstallConfig,
  plans: readonly SetupPlan[],
  service: ServiceManager,
  spec: ServiceSpec,
): string {
  const runtime = runtimeLayout(ctx, service.kind);
  const lines = [
    "agent-hub install plan",
    "",
    ...plans.flatMap((plan) => plan.settings),
    "Files:",
    `  ${paths.stateDir}/ (0700) with bin/, logs/, backup/`,
    ...(hostPlatform(ctx) === "win32"
      ? [
          "  access list (icacls, by SID): the state dir and its secret files open only to you, SYSTEM and Administrators",
        ]
      : []),
    ...plans.flatMap((plan) => plan.filesEarly),
    `  ${paths.config}: ${existsSync(paths.config) ? "keep" : "create"}`,
    ...plans.flatMap((plan) => plan.filesLate),
    `  ${paths.manifest} (0600)`,
    ...(runtime === null
      ? []
      : [`  ${runtime.runtimeNode} (0755, the service's own copy of the bundled node)`]),
    "",
    ...service.planInstall(spec),
    `  then wait up to ${Math.round(ctx.metaTimeoutMs / 1000)} s for http://127.0.0.1:${config.apiPort}/api/meta`,
    "",
    linkPlanLine(ctx, paths),
    "",
  ];
  return lines.join("\n");
}

/** The step a setup named in its error (`SetupStepError`), else the one the CLI was at. */
export function stepOf(error: unknown, fallback: string): string {
  const named = error as { name?: unknown; step?: unknown } | null;
  return named?.name === "SetupStepError" && typeof named.step === "string" ? named.step : fallback;
}

/** Asks y/N on a TTY; without `--yes` and without a TTY, refuses. Returns true to proceed. */
export async function confirm(io: Io, yes: boolean, command: string): Promise<boolean> {
  if (yes) return true;
  if (!io.isTty) {
    io.err(`agent-hub ${command}: nothing changed; run it in a terminal or pass --yes.\n`);
    return false;
  }
  const answer = (await io.ask("Proceed? [y/N] ")).trim().toLowerCase();
  if (answer === "y" || answer === "yes") return true;
  io.err(`agent-hub ${command}: nothing changed.\n`);
  return false;
}

function mkdirMode(path: string, mode: number): void {
  mkdirSync(path, { recursive: true, mode });
  chmodSync(path, mode);
}

function writeFileAtomic(path: string, bytes: Buffer | string, mode: number): void {
  writeAtomic(path, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, "utf8"), mode);
}

/** Step: state dir, config and link. */
function prepareStateDir(ctx: InstallContext, paths: InstallPaths): string | null {
  mkdirMode(paths.stateDir, 0o700);
  for (const dir of [paths.binDir, paths.logsDir, paths.backupDir]) mkdirMode(dir, 0o700);
  if (!existsSync(paths.config)) writeFileAtomic(paths.config, "{}\n", 0o600);
  makeProviderConfigExplicit(ctx, paths);

  return makeLink(ctx, paths);
}

/**
 * FB-49 P6 (AD-117): the config names its providers explicitly (`configVersion: 2`, Claude's
 * package first). The file is backed up once before it changes; an unreadable file is left alone
 * (preflight already refused it).
 */
function makeProviderConfigExplicit(ctx: InstallContext, paths: InstallPaths): void {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(paths.config, "utf8"));
  } catch {
    return;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return;
  const { config, changed } = explicitProviderConfig(raw as Record<string, unknown>);
  if (!changed) return;
  const stamp = ctx.now().toISOString().replaceAll(":", "-");
  writeFileAtomic(join(paths.backupDir, `config.${stamp}.json`), readFileSync(paths.config), 0o600);
  writeFileAtomic(paths.config, `${JSON.stringify(config, null, 2)}\n`, 0o600);
}

export async function installCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
  /** Set to `wrote: true` at the first write: after it, "nothing changed" is no longer true. */
  progress?: { wrote: boolean },
): Promise<Exit> {
  const flags = parseFlags(args);
  if (typeof flags === "string") {
    io.err(`agent-hub install: unknown option "${flags}".\n${INSTALL_USAGE}`);
    return Exit.usage;
  }
  // A bundle installs only while `current` points at it: the recorded paths name `current`.
  // A dry run may come from a version that is not current yet (the plan's paths are the same).
  const notCurrent =
    flags.dryRun && ctx.layout.kind === "bundle" && readCurrent(ctx.layout.installRoot) !== null
      ? null
      : currentProblem(ctx.layout);
  if (notCurrent !== null) {
    io.err(`agent-hub install: ${notCurrent}. Nothing changed.\n`);
    return Exit.error;
  }
  const paths = installPaths(ctx);

  // 1. Preflight (read-only): the generic checks, then each connected plugin's own.
  const connected = await connectedSetups(paths, ctx.setupLoader);
  const previous = readManifest(paths.manifest);
  const runs: SetupRun[] = connected.setups.map((loaded) => ({
    loaded,
    context: setupContext(ctx, paths, loaded.setup, connected.config, previous?.record ?? null),
  }));
  const result = await preflight(ctx, paths, runs, connected.failures);
  const service = await buildService(ctx, paths, previous);
  // For the plan and the service check only; step 6 reads it again, after the setups ran.
  let earlyPathBin: string | null = null;
  try {
    earlyPathBin = result.ok ? servicePathBin(runs, result.states) : null;
  } catch {
    earlyPathBin = null;
  }
  const earlySpec = serviceSpec(ctx, paths, result.config, earlyPathBin, service.kind);
  if (result.ok) {
    const problem = await service.problem(earlySpec);
    if (problem !== null) result.checks.push({ name: "service", ok: false, detail: problem });
  }
  if (!result.ok || result.config === null || result.checks.some((check) => !check.ok)) {
    for (const check of result.checks.filter((c) => !c.ok)) {
      io.err(`agent-hub install: preflight check "${check.name}" failed: ${check.detail}\n`);
    }
    io.err("agent-hub install: nothing changed.\n");
    return Exit.error;
  }
  const config = result.config;
  const setupFlags: SetupFlags = { rotateToken: flags.rotateToken };

  // 2. Plan, 3. confirm.
  io.out(
    planText(
      ctx,
      paths,
      config,
      runs.map((run, i) => run.loaded.setup.plan(run.context, result.states[i], setupFlags)),
      service,
      earlySpec,
    ),
  );
  if (flags.dryRun) {
    io.out("Dry run: nothing changed.\n");
    return Exit.ok;
  }
  if (!(await confirm(io, flags.yes, "install"))) return Exit.error;

  let step = "state dir";
  if (progress) progress.wrote = true;
  try {
    // 4. State dir, config, link.
    const linkNote = prepareStateDir(ctx, paths);
    if (linkNote !== null) io.out(linkNote);
    step = "access list";
    secureStateAcl(ctx, paths);

    // 5. Each plugin's setup (Claude: token, shim, settings + backup, MCP server); its manifest
    // fields are written as they are recorded.
    step = "settings";
    // What the last install recorded stays until each setup records again: a setup that is idle
    // now, or one that fails before its own record, must still be undoable by uninstall.
    const ranIds = runs.map((run) => run.loaded.specifier);
    const idle = (previous?.setups ?? []).filter((id) => !ranIds.includes(id));
    const fields: Record<string, unknown> = {};
    if (previous) {
      for (const [key, value] of Object.entries(previous.record)) {
        if (!(GENERIC_MANIFEST_KEYS as readonly string[]).includes(key)) fields[key] = value;
      }
    }
    const setups = [...new Set([...ranIds, ...idle])];
    const version = cliVersion(ctx);
    const installedAt = ctx.now().toISOString();
    // A bundle records the fingerprint of the settings it wrote, so that `update` and `rollback`
    // can tell whether another version changes them.
    const bundleSettings =
      ctx.layout.kind === "bundle" ? readBundleSettings(ctx.layout.root) : null;
    const writeManifest = () => {
      const manifest = {
        version,
        installedAt,
        ...fields,
        ...(bundleSettings === null ? {} : { settings: bundleSettings }),
        setups,
        ...(service.kind === "launchd" ? { plistPath: service.path } : {}),
        label: service.label,
        service: { kind: service.kind, path: service.path, portOffset: config.portOffset },
      };
      writeFileAtomic(paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
    };
    for (const [i, run] of runs.entries()) {
      await run.loaded.setup.install(run.context, result.states[i], setupFlags, {
        out: (text) => io.out(text),
        record: (recorded) => {
          const clash = GENERIC_MANIFEST_KEYS.find((key) => Object.hasOwn(recorded, key));
          if (clash) throw new Error(`${run.loaded.specifier} records the reserved key ${clash}`);
          Object.assign(fields, recorded);
          writeManifest();
        },
      });
    }
    // A home with no plugin that records anything still gets its manifest.
    writeManifest();
    // The tokens the setups wrote now exist: Windows lists are set on them too.
    step = "access list";
    secureStateAcl(ctx, paths);

    // 6. The service (launchd: plist then launchctl; the others: see the manager).
    step = service.kind === "launchd" ? "LaunchAgent" : "service";
    const spec = serviceSpec(ctx, paths, config, servicePathBin(runs, result.states), service.kind);
    // FB-118: the copy the definition names is in place before the service is loaded.
    const runtime = runtimeLayout(ctx, service.kind);
    if (runtime !== null) {
      const serviceStep = step;
      step = "runtime node";
      placeRuntimeNode(join(runtime.root, bundleNodeRelative()), runtime.runtimeNode);
      step = serviceStep;
    }
    const installed = await service.install(spec, (name) => {
      step = name;
    });
    if (!installed.ok) {
      io.err(
        `agent-hub install: ${installed.action} failed (${installed.code})` +
          `${installed.stderr ? `: ${installed.stderr}` : ""}. Read ${spec.errLog}; ` +
          `the installed files stay in place.${installed.hint ? ` ${installed.hint}` : ""}\n`,
      );
      return Exit.error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(`agent-hub install: failed at ${stepOf(error, step)}: ${message}\n`);
    return Exit.error;
  }

  // 7. Verify.
  if (flags.noWait) {
    io.out("The service is installed; not waiting for the core (--no-wait).\n");
    return Exit.ok;
  }
  const meta = await waitForMeta(config.apiPort, ctx.metaTimeoutMs);
  if (!meta) {
    const text = await noAnswerText(ctx, paths, service, config.apiPort);
    io.err(`agent-hub install: ${text} The installed files stay in place.\n`);
    return Exit.error;
  }
  const notes = (await service.notes()).map((note) => `${note}\n`).join("");
  io.out(
    `agent-hub core ${meta.coreVersion} is running at http://localhost:${config.apiPort}.\n` +
      `${notes}Next step: agent-hub pair\n`,
  );
  return Exit.ok;
}
