/**
 * `agent-hub install [--dry-run] [--yes] [--rotate-token]` (story 1.6; R4, R8; AD-28), run by
 * the user: preflight → plan → confirm → state dir → the connected plugins' setup (Claude: the
 * hook block, token, shim and MCP server) → plist → launchctl → meta wait. Output and files
 * hold paths, event names and hashes only.
 *
 * FB-49 P10 (AD-115): everything Claude-specific lives in `@agent-hub/provider-claude/setup`;
 * this file keeps the generic shell and calls the setup of every connected provider package.
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import type { SetupFlags, SetupPlan } from "@agent-hub/contract/provider/setup";
import { explicitProviderConfig } from "@agent-hub/core/internal/config-defaults";
import { writeAtomic } from "../install/atomic.ts";
import {
  type InstallConfig,
  type InstallContext,
  type InstallPaths,
  installPaths,
  LAUNCHD_LABEL,
} from "../install/context.ts";
import {
  bootout,
  bootstrap,
  domainTarget,
  serviceTarget,
  waitForMeta,
} from "../install/launchd.ts";
import { GENERIC_MANIFEST_KEYS, readManifest } from "../install/manifest.ts";
import { buildPlist } from "../install/plist.ts";
import { linkPointsTo, preflight, type SetupRun } from "../install/preflight.ts";
import { connectedSetups, setupContext } from "../install/providers.ts";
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
}

function parseFlags(args: readonly string[]): InstallFlags | string {
  const flags: InstallFlags = { dryRun: false, yes: false, rotateToken: false };
  for (const arg of args) {
    if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--rotate-token") flags.rotateToken = true;
    else return arg;
  }
  return flags;
}

function cliVersion(ctx: InstallContext): string {
  try {
    const pkg = JSON.parse(
      readFileSync(join(ctx.repoRoot, "packages", "cli", "package.json"), "utf8"),
    ) as { version?: unknown };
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
): string {
  const linkAction = linkPointsTo(paths.link, ctx.cliBin)
    ? "keep"
    : existsSync(paths.link) || isLink(paths.link)
      ? "replace"
      : "create";
  const lines = [
    "agent-hub install plan",
    "",
    ...plans.flatMap((plan) => plan.settings),
    "Files:",
    `  ${paths.stateDir}/ (0700) with bin/, logs/, backup/`,
    ...plans.flatMap((plan) => plan.filesEarly),
    `  ${paths.config}: ${existsSync(paths.config) ? "keep" : "create"}`,
    ...plans.flatMap((plan) => plan.filesLate),
    `  ${paths.manifest} (0600)`,
    "",
    `LaunchAgent: ${paths.plist}`,
    `  label ${LAUNCHD_LABEL}, runs ${ctx.nodePath} ${ctx.coreMain}`,
    `  logs ${paths.launchdOutLog}, ${paths.launchdErrLog}`,
    "",
    "launchctl:",
    `  launchctl bootout ${serviceTarget(ctx)} (errors ignored)`,
    `  launchctl bootstrap ${domainTarget(ctx)} ${paths.plist}`,
    `  then wait up to ${Math.round(ctx.metaTimeoutMs / 1000)} s for http://127.0.0.1:${config.apiPort}/api/meta`,
    "",
    `Link: ${paths.link} -> ${ctx.cliBin} (${linkAction})`,
    "",
  ];
  return lines.join("\n");
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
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
function prepareStateDir(ctx: InstallContext, paths: InstallPaths): void {
  mkdirMode(paths.stateDir, 0o700);
  for (const dir of [paths.binDir, paths.logsDir, paths.backupDir]) mkdirMode(dir, 0o700);
  if (!existsSync(paths.config)) writeFileAtomic(paths.config, "{}\n", 0o600);
  makeProviderConfigExplicit(ctx, paths);

  mkdirSync(paths.linkDir, { recursive: true });
  if (!linkPointsTo(paths.link, ctx.cliBin)) {
    const temp = `${paths.link}.agent-hub-${process.pid}.tmp`;
    rmSync(temp, { force: true });
    symlinkSync(ctx.cliBin, temp);
    renameSync(temp, paths.link);
  }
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
): Promise<Exit> {
  const flags = parseFlags(args);
  if (typeof flags === "string") {
    io.err(`agent-hub install: unknown option "${flags}".\n${INSTALL_USAGE}`);
    return Exit.usage;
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
  if (!result.ok || result.config === null) {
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
    ),
  );
  if (flags.dryRun) {
    io.out("Dry run: nothing changed.\n");
    return Exit.ok;
  }
  if (!(await confirm(io, flags.yes, "install"))) return Exit.error;

  let step = "state dir";
  try {
    // 4. State dir, config, link.
    prepareStateDir(ctx, paths);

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
    const writeManifest = () => {
      const manifest = {
        version,
        installedAt,
        ...fields,
        setups,
        plistPath: paths.plist,
        label: LAUNCHD_LABEL,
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

    // 6. LaunchAgent.
    step = "LaunchAgent";
    const pathBin =
      runs
        .map((run, i) => run.loaded.setup.servicePathBin?.(run.context, result.states[i]) ?? null)
        .find((bin) => bin !== null) ?? null;
    mkdirSync(paths.launchAgentsDir, { recursive: true });
    writeFileAtomic(
      paths.plist,
      buildPlist({
        nodePath: ctx.nodePath,
        coreMain: ctx.coreMain,
        stateDir: paths.stateDir,
        pathBin,
        portOffset: config.portOffset,
        outLog: paths.launchdOutLog,
        errLog: paths.launchdErrLog,
      }),
      0o644,
    );

    step = "launchctl";
    await bootout(ctx);
    const loaded = await bootstrap(ctx, paths.plist);
    if (!loaded.ok) {
      io.err(
        `agent-hub install: launchctl bootstrap failed (${loaded.code})` +
          `${loaded.stderr ? `: ${loaded.stderr}` : ""}. Read ${paths.launchdErrLog}; ` +
          "the installed files stay in place.\n",
      );
      return Exit.error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(`agent-hub install: failed at ${stepOf(error, step)}: ${message}\n`);
    return Exit.error;
  }

  // 7. Verify.
  const meta = await waitForMeta(config.apiPort, ctx.metaTimeoutMs);
  if (!meta) {
    io.err(
      `agent-hub install: the core did not answer http://127.0.0.1:${config.apiPort}/api/meta ` +
        `within ${Math.round(ctx.metaTimeoutMs / 1000)} s. Read ${paths.launchdErrLog}; ` +
        "the installed files stay in place.\n",
    );
    return Exit.error;
  }
  io.out(
    `agent-hub core ${meta.coreVersion} is running at http://localhost:${config.apiPort}.\n` +
      "Next step: agent-hub pair\n",
  );
  return Exit.ok;
}
