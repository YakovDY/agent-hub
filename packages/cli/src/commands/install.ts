/**
 * `agent-hub install [--dry-run] [--yes] [--rotate-token]` (story 1.6; R4, R8; AD-28), run by
 * the user: preflight → plan → confirm → state dir → settings → plist → launchctl → meta wait.
 * Output and files hold paths, event names and hashes only.
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { editAtomically, readState, writeAtomic } from "../install/atomic.ts";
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
import { type InstallManifest, readManifest, sha256 } from "../install/manifest.ts";
import { buildPlist } from "../install/plist.ts";
import { linkPointsTo, preflight } from "../install/preflight.ts";
import {
  applyBlock,
  type EventEntry,
  formatSettings,
  isJsonObject,
  readEvents,
  stripBlock,
} from "../install/settings-block.ts";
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

const TOKEN_LINE = /^Authorization: Bearer [A-Za-z0-9_-]{43}\r?\n?$/;

function hasValidToken(path: string): boolean {
  try {
    return TOKEN_LINE.test(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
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

/** Settings as read now (for the plan only; the edit re-reads). */
function currentSettings(paths: InstallPaths): Record<string, unknown> | null {
  const state = readState(paths.settings);
  if (state.bytes === null) return null;
  const parsed = JSON.parse(state.bytes.toString("utf8")) as unknown;
  return isJsonObject(parsed) ? parsed : null;
}

function planText(
  ctx: InstallContext,
  paths: InstallPaths,
  config: InstallConfig,
  events: readonly EventEntry[],
  flags: InstallFlags,
): string {
  const settings = currentSettings(paths);
  const existingGroups = settings ? stripBlock(settings, paths.shim, { dropEmptied: false }) : null;
  const tokenAction = !hasValidToken(paths.hookToken)
    ? "create"
    : flags.rotateToken
      ? "replace (--rotate-token)"
      : "keep";
  const linkAction = linkPointsTo(paths.link, ctx.cliBin)
    ? "keep"
    : existsSync(paths.link) || isLink(paths.link)
      ? "replace"
      : "create";
  const lines = [
    "agent-hub install plan",
    "",
    `Settings: ${paths.settings}${settings ? "" : " (absent: it will be created)"}`,
    ...(settings
      ? [`  back up its bytes to ${join(paths.backupDir, "claude-settings.<UTC>.json")} (0600)`]
      : []),
    ...(existingGroups && existingGroups.removed > 0
      ? [`  replace ${existingGroups.removed} existing agent-hub hook group(s)`]
      : []),
    `  add one agent-hub hook group per event: ${events.map((e) => e.event).join(", ")}`,
    `  hook command: ${paths.shim} <Event> <maxTimeSec> ${paths.stateDir}`,
    "  every other key and hook stays unchanged",
    "",
    "Files:",
    `  ${paths.stateDir}/ (0700) with bin/, logs/, backup/`,
    `  ${paths.hookToken} (0600): ${tokenAction}`,
    `  ${paths.config}: ${existsSync(paths.config) ? "keep" : "create"}`,
    `  ${paths.shim} (0755): copy of ${ctx.shimSource}`,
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

/** Removes `dir` only when it is empty; never throws. */
export function removeEmptyDir(dir: string): void {
  try {
    rmdirSync(dir);
  } catch {
    // Not empty, or already gone.
  }
}

function mkdirMode(path: string, mode: number): void {
  mkdirSync(path, { recursive: true, mode });
  chmodSync(path, mode);
}

function writeFileAtomic(path: string, bytes: Buffer | string, mode: number): void {
  writeAtomic(path, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, "utf8"), mode);
}

/** Step: state dir, token, config, shim, link. */
function prepareStateDir(ctx: InstallContext, paths: InstallPaths, rotateToken: boolean): void {
  mkdirMode(paths.stateDir, 0o700);
  for (const dir of [paths.binDir, paths.logsDir, paths.backupDir]) mkdirMode(dir, 0o700);
  if (rotateToken || !hasValidToken(paths.hookToken)) {
    const token = randomBytes(32).toString("base64url");
    writeFileAtomic(paths.hookToken, `Authorization: Bearer ${token}\n`, 0o600);
  } else {
    chmodSync(paths.hookToken, 0o600);
  }
  if (!existsSync(paths.config)) writeFileAtomic(paths.config, "{}\n", 0o600);
  writeFileAtomic(paths.shim, readFileSync(ctx.shimSource), 0o755);

  mkdirSync(paths.linkDir, { recursive: true });
  if (!linkPointsTo(paths.link, ctx.cliBin)) {
    const temp = `${paths.link}.agent-hub-${process.pid}.tmp`;
    rmSync(temp, { force: true });
    symlinkSync(ctx.cliBin, temp);
    renameSync(temp, paths.link);
  }
}

function backupName(ctx: InstallContext, paths: InstallPaths): string {
  const stamp = ctx.now().toISOString().replaceAll(":", "-");
  let path = join(paths.backupDir, `claude-settings.${stamp}.json`);
  for (let n = 2; existsSync(path); n += 1) {
    path = join(paths.backupDir, `claude-settings.${stamp}-${n}.json`);
  }
  return path;
}

/** Step: settings edit with backup, then the manifest. */
function installSettings(
  ctx: InstallContext,
  paths: InstallPaths,
  events: readonly EventEntry[],
): InstallManifest {
  let claudeDirCreated = false;
  if (!existsSync(paths.claudeDir) && !isLink(paths.claudeDir)) {
    mkdirMode(paths.claudeDir, 0o700);
    claudeDirCreated = true;
  }
  const backupPath = backupName(ctx, paths);
  let wroteBackup = false;
  let post: Buffer = Buffer.alloc(0);
  let outcome: ReturnType<typeof editAtomically>;
  try {
    outcome = editAtomically(paths.settings, (before) => {
      let parsed: unknown = {};
      if (before.bytes !== null) {
        parsed = JSON.parse(before.bytes.toString("utf8"));
        writeFileSync(backupPath, before.bytes, { mode: 0o600 });
        chmodSync(backupPath, 0o600);
        wroteBackup = true;
      } else if (wroteBackup) {
        rmSync(backupPath, { force: true });
        wroteBackup = false;
      }
      if (!isJsonObject(parsed)) throw new Error(`${paths.settings} must hold a JSON object`);
      post = formatSettings(applyBlock(parsed, events, paths.shim, paths.stateDir).settings);
      return { write: post };
    });
  } catch (error) {
    if (wroteBackup) rmSync(backupPath, { force: true });
    if (claudeDirCreated) removeEmptyDir(paths.claudeDir);
    throw error;
  }
  const before = outcome.before;
  const preSha256 = before.bytes === null ? null : sha256(before.bytes);
  const manifest: InstallManifest = {
    version: cliVersion(ctx),
    installedAt: ctx.now().toISOString(),
    preSha256,
    postSha256: sha256(post),
    backupPath: before.bytes === null ? null : backupPath,
    settingsWasAbsent: before.bytes === null,
    claudeDirCreated,
    events: events.map((e) => e.event),
    plistPath: paths.plist,
    label: LAUNCHD_LABEL,
  };
  // A re-install over our own last write keeps pointing at the first pre-install bytes.
  const previous = readManifest(paths.manifest);
  if (previous && preSha256 !== null && previous.postSha256 === preSha256) {
    manifest.preSha256 = previous.preSha256;
    manifest.backupPath = previous.backupPath;
    manifest.settingsWasAbsent = previous.settingsWasAbsent;
    manifest.claudeDirCreated = previous.claudeDirCreated;
  }
  writeFileAtomic(paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
  return manifest;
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

  // 1. Preflight (read-only).
  const result = await preflight(ctx, paths);
  if (!result.ok || result.config === null) {
    for (const check of result.checks.filter((c) => !c.ok)) {
      io.err(`agent-hub install: preflight check "${check.name}" failed: ${check.detail}\n`);
    }
    io.err("agent-hub install: nothing changed.\n");
    return Exit.error;
  }
  const config = result.config;
  const claudeBin = config.claudeBin ?? "claude";
  const events = readEvents(ctx.eventsPath);

  // 2. Plan, 3. confirm.
  io.out(planText(ctx, paths, config, events, flags));
  if (flags.dryRun) {
    io.out("Dry run: nothing changed.\n");
    return Exit.ok;
  }
  if (!(await confirm(io, flags.yes, "install"))) return Exit.error;

  let step = "state dir";
  try {
    // 4. State dir, token, config, shim, link.
    prepareStateDir(ctx, paths, flags.rotateToken);

    // 5. Settings + backup + manifest.
    step = "settings";
    const manifest = installSettings(ctx, paths, events);
    io.out(
      `Settings: ${paths.settings} now holds ${manifest.events.length} agent-hub hook group(s)` +
        `${manifest.backupPath ? `; backup ${manifest.backupPath}` : ""}.\n`,
    );

    // 6. LaunchAgent.
    step = "LaunchAgent";
    mkdirSync(paths.launchAgentsDir, { recursive: true });
    writeFileAtomic(
      paths.plist,
      buildPlist({
        nodePath: ctx.nodePath,
        coreMain: ctx.coreMain,
        stateDir: paths.stateDir,
        claudeBin,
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
    io.err(`agent-hub install: failed at ${step}: ${message}\n`);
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
