/**
 * `agent-hub install [--dry-run] [--yes] [--rotate-token]` (story 1.6; R4, R8; AD-28), run by
 * the user: preflight → plan → confirm → state dir → settings → MCP server → plist →
 * launchctl → meta wait. Output and files hold paths, event names and hashes only.
 *
 * E02 story 6 (R7, AD-47): the settings edit also adds the share tool's allow rule (same
 * backed-up atomic write as the hook block), and the user-scope MCP server `agent-hub` is
 * added through `claude mcp add --scope user` when `claude mcp get` shows it absent; the
 * manifest records what was added so uninstall removes only that.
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
import { explicitProviderConfig } from "@agent-hub/core/internal/config-defaults";
import { editAtomically, readState, writeAtomic } from "../install/atomic.ts";
import {
  type InstallConfig,
  type InstallContext,
  type InstallPaths,
  installPaths,
  LAUNCHD_LABEL,
} from "../install/context.ts";
import { type HookForm, hookForm } from "../install/hook-form.ts";
import {
  bootout,
  bootstrap,
  domainTarget,
  serviceTarget,
  waitForMeta,
} from "../install/launchd.ts";
import { type InstallManifest, readManifest, sha256 } from "../install/manifest.ts";
import { type McpState, mcpAdd, mcpAddArgs, SHARE_ALLOW_RULE } from "../install/mcp.ts";
import { buildPlist } from "../install/plist.ts";
import { linkPointsTo, preflight } from "../install/preflight.ts";
import {
  applyAllowRule,
  applyBlock,
  type EventEntry,
  formatSettings,
  hasAllowRule,
  hasBlock,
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

/** The hook command form for this install's OS (win32: Node shim, exec form). */
function installHookForm(ctx: InstallContext): HookForm {
  return hookForm({ platform: ctx.platform ?? process.platform, nodePath: ctx.nodePath });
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
  mcp: McpState | null,
): string {
  const form = installHookForm(ctx);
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
    form.kind === "node"
      ? `  hook command: ${form.nodePath} ${paths.nodeShim} <Event> <maxTimeSec> ${paths.stateDir} (exec form)`
      : `  hook command: ${paths.shim} <Event> <maxTimeSec> ${paths.stateDir}`,
    `  allow rule ${SHARE_ALLOW_RULE} in permissions.allow (${
      settings && hasAllowRule(settings, SHARE_ALLOW_RULE) ? "keep: already there" : "add"
    })`,
    "  every other key and hook stays unchanged",
    "",
    `MCP server (user scope): ${config.claudeBin ?? "claude"} ${mcpAddArgs(ctx).join(" ")} (${
      mcp === "ours" ? "keep: already registered" : "add"
    })`,
    "  claude writes its own config; the installer never edits ~/.claude.json",
    "",
    "Files:",
    `  ${paths.stateDir}/ (0700) with bin/, logs/, backup/`,
    `  ${paths.hookToken} (0600): ${tokenAction}`,
    `  ${paths.config}: ${existsSync(paths.config) ? "keep" : "create"}`,
    form.kind === "node"
      ? `  ${paths.nodeShim} (0755): copy of ${ctx.nodeShimSource}`
      : `  ${paths.shim} (0755): copy of ${ctx.shimSource}`,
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
  makeProviderConfigExplicit(ctx, paths);
  if (installHookForm(ctx).kind === "node") {
    writeFileAtomic(paths.nodeShim, readFileSync(ctx.nodeShimSource), 0o755);
  } else {
    writeFileAtomic(paths.shim, readFileSync(ctx.shimSource), 0o755);
  }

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

function backupName(ctx: InstallContext, paths: InstallPaths): string {
  const stamp = ctx.now().toISOString().replaceAll(":", "-");
  let path = join(paths.backupDir, `claude-settings.${stamp}.json`);
  for (let n = 2; existsSync(path); n += 1) {
    path = join(paths.backupDir, `claude-settings.${stamp}-${n}.json`);
  }
  return path;
}

/** Step: settings edit (hook block and allow rule) with backup, then the manifest. */
function installSettings(
  ctx: InstallContext,
  paths: InstallPaths,
  events: readonly EventEntry[],
  mcp: { claudeBin: string | null; state: McpState | null },
): InstallManifest {
  let claudeDirCreated = false;
  if (!existsSync(paths.claudeDir) && !isLink(paths.claudeDir)) {
    mkdirMode(paths.claudeDir, 0o700);
    claudeDirCreated = true;
  }
  const backupPath = backupName(ctx, paths);
  let wroteBackup = false;
  let post: Buffer = Buffer.alloc(0);
  let ruleAdded = false;
  // Our install still in place before this edit: the hook block and the rule both there.
  let ourRuleInPlace = false;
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
      ourRuleInPlace = hasBlock(parsed, paths.shim) && hasAllowRule(parsed, SHARE_ALLOW_RULE);
      const withBlock = applyBlock(
        parsed,
        events,
        paths.shim,
        paths.stateDir,
        installHookForm(ctx),
      ).settings;
      // The share tool's allow rule rides in the same backed-up atomic write (AD-47).
      const withRule = applyAllowRule(withBlock, SHARE_ALLOW_RULE);
      ruleAdded = withRule.added;
      post = formatSettings(withRule.settings);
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
    mcpServerAdded: false,
    allowRuleAdded: ruleAdded,
    claudeBin: mcp.claudeBin,
  };
  // A re-install over our own last write keeps pointing at the first pre-install bytes, and
  // keeps what the first install added.
  const previous = readManifest(paths.manifest);
  const carried = previous !== null && preSha256 !== null && previous.postSha256 === preSha256;
  if (previous && carried) {
    manifest.preSha256 = previous.preSha256;
    manifest.backupPath = previous.backupPath;
    manifest.settingsWasAbsent = previous.settingsWasAbsent;
    manifest.claudeDirCreated = previous.claudeDirCreated;
  }
  // The rule our earlier install added stays ours while that install is still in place, even
  // when settings.json changed since our last write (else uninstall would leave it behind).
  if (previous?.allowRuleAdded && (carried || ourRuleInPlace)) manifest.allowRuleAdded = true;
  // The MCP server lives outside settings.json: also kept while `mcp get` still shows ours.
  if (previous?.mcpServerAdded && (carried || mcp.state === "ours")) {
    manifest.mcpServerAdded = true;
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
  io.out(planText(ctx, paths, config, events, flags, result.mcp));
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
    const manifest = installSettings(ctx, paths, events, {
      claudeBin: config.claudeBin,
      state: result.mcp,
    });
    io.out(
      `Settings: ${paths.settings} now holds ${manifest.events.length} agent-hub hook group(s)` +
        ` and the ${SHARE_ALLOW_RULE} allow rule` +
        `${manifest.backupPath ? `; backup ${manifest.backupPath}` : ""}.\n`,
    );

    // 5b. The user-scope MCP server, through the CLI (never by editing ~/.claude.json).
    step = "MCP server";
    if (result.mcp === "ours") {
      io.out("MCP server: agent-hub is already registered for this checkout.\n");
    } else {
      const added = await mcpAdd(ctx, claudeBin);
      if (!added.ok) {
        throw new Error(
          `claude mcp add exited ${added.code}${added.stderr ? `: ${added.stderr}` : ""}`,
        );
      }
      manifest.mcpServerAdded = true;
      writeFileAtomic(paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
      io.out(`MCP server: agent-hub added at user scope (${ctx.mcpShareMain}).\n`);
    }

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
