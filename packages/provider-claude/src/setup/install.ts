/**
 * Claude's part of `agent-hub install` (story 1.6; R4, R8; AD-28; moved here by FB-49 P10): the
 * hook token and shim copy, the hook block and the share tool's allow rule in
 * `~/.claude/settings.json` (backed up, atomic), and the user-scope MCP server `agent-hub`
 * through `claude mcp add`. The manifest records what was added so uninstall removes only that.
 * The CLI owns the state dir, the config, the link and the service; the file helpers come in
 * through the context.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type SetupContext,
  type SetupFlags,
  type SetupInstallIo,
  type SetupPlan,
  SetupStepError,
} from "@agent-hub/contract/provider/setup";
import { type HookForm, hookForm } from "./hook-form.ts";
import { type ClaudePaths, claudeInputs, claudePaths, mcpEnv, resolveClaudeBin } from "./inputs.ts";
import { mcpAdd, mcpAddArgs, mcpRemove, SHARE_ALLOW_RULE } from "./mcp.ts";
import type { ClaudeState } from "./preflight.ts";
import {
  applyAllowRule,
  applyBlock,
  type EventEntry,
  formatSettings,
  hasAllowRule,
  hasBlock,
  isJsonObject,
  stripBlock,
} from "./settings-block.ts";
import { claudeManifestOf } from "./sources.ts";

export function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const TOKEN_LINE = /^Authorization: Bearer [A-Za-z0-9_-]{43}\r?\n?$/;

function hasValidToken(path: string): boolean {
  try {
    return TOKEN_LINE.test(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
}

/** The hook command form for this install's OS (win32: Node shim, exec form). */
export function installHookForm(ctx: SetupContext): HookForm {
  return hookForm({ platform: ctx.platform, nodePath: ctx.nodePath });
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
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

/** Settings as read now (for the plan only; the edit re-reads). */
function currentSettings(ctx: SetupContext, paths: ClaudePaths): Record<string, unknown> | null {
  const state = ctx.files.readState(paths.settings);
  if (state.bytes === null) return null;
  const parsed = JSON.parse(state.bytes.toString("utf8")) as unknown;
  return isJsonObject(parsed) ? parsed : null;
}

export function claudePlan(ctx: SetupContext, state: ClaudeState, flags: SetupFlags): SetupPlan {
  const paths = claudePaths(ctx);
  const form = installHookForm(ctx);
  const inputs = claudeInputs(ctx);
  const settings = currentSettings(ctx, paths);
  const existingGroups = settings ? stripBlock(settings, paths.shim, { dropEmptied: false }) : null;
  const tokenAction = !hasValidToken(paths.hookToken)
    ? "create"
    : flags.rotateToken
      ? "replace (--rotate-token)"
      : "keep";
  return {
    settings: [
      `Settings: ${paths.settings}${settings ? "" : " (absent: it will be created)"}`,
      ...(settings
        ? [`  back up its bytes to ${join(ctx.backupDir, "claude-settings.<UTC>.json")} (0600)`]
        : []),
      ...(existingGroups && existingGroups.removed > 0
        ? [`  replace ${existingGroups.removed} existing agent-hub hook group(s)`]
        : []),
      `  add one agent-hub hook group per event: ${state.events.map((e) => e.event).join(", ")}`,
      form.kind === "node"
        ? `  hook command: ${form.nodePath} ${paths.nodeShim} <Event> <maxTimeSec> ${ctx.stateDir} (exec form)`
        : `  hook command: ${paths.shim} <Event> <maxTimeSec> ${ctx.stateDir}`,
      `  allow rule ${SHARE_ALLOW_RULE} in permissions.allow (${
        settings && hasAllowRule(settings, SHARE_ALLOW_RULE) ? "keep: already there" : "add"
      })`,
      "  every other key and hook stays unchanged",
      "",
      `MCP server (user scope): ${state.claudeBin ?? "claude"} ${mcpAddArgs(mcpEnv(ctx)).join(" ")} (${
        state.mcp === "ours"
          ? "keep: already registered"
          : state.mcp === "stale" || state.mcp === "dead"
            ? "replace: registered at another place"
            : "add"
      })`,
      "  claude writes its own config; the installer never edits ~/.claude.json",
      "",
    ],
    filesEarly: [`  ${paths.hookToken} (0600): ${tokenAction}`],
    filesLate: [
      form.kind === "node"
        ? `  ${paths.nodeShim} (0755): copy of ${inputs.nodeShimSource}`
        : `  ${paths.shim} (0755): copy of ${inputs.shimSource}`,
    ],
  };
}

function backupName(ctx: SetupContext): string {
  const stamp = ctx.now().toISOString().replaceAll(":", "-");
  let path = join(ctx.backupDir, `claude-settings.${stamp}.json`);
  for (let n = 2; existsSync(path); n += 1) {
    path = join(ctx.backupDir, `claude-settings.${stamp}-${n}.json`);
  }
  return path;
}

/** Step: the hook token and the shim copy. */
function writeTokenAndShim(ctx: SetupContext, paths: ClaudePaths, rotateToken: boolean): void {
  const inputs = claudeInputs(ctx);
  if (rotateToken || !hasValidToken(paths.hookToken)) {
    const token = randomBytes(32).toString("base64url");
    ctx.files.writeAtomic(paths.hookToken, Buffer.from(`Authorization: Bearer ${token}\n`), 0o600);
  } else {
    chmodSync(paths.hookToken, 0o600);
  }
  if (installHookForm(ctx).kind === "node") {
    ctx.files.writeAtomic(paths.nodeShim, readFileSync(inputs.nodeShimSource), 0o755);
  } else {
    ctx.files.writeAtomic(paths.shim, readFileSync(inputs.shimSource), 0o755);
  }
}

/** Step: settings edit (hook block and allow rule) with backup; returns the manifest fields. */
function installSettings(
  ctx: SetupContext,
  paths: ClaudePaths,
  state: ClaudeState,
): Record<string, unknown> {
  let claudeDirCreated = false;
  if (!existsSync(paths.claudeDir) && !isLink(paths.claudeDir)) {
    mkdirMode(paths.claudeDir, 0o700);
    claudeDirCreated = true;
  }
  const events: readonly EventEntry[] = state.events;
  const backupPath = backupName(ctx);
  let wroteBackup = false;
  let post: Buffer = Buffer.alloc(0);
  let ruleAdded = false;
  // Our install still in place before this edit: the hook block and the rule both there.
  let ourRuleInPlace = false;
  let outcome: ReturnType<SetupContext["files"]["editAtomically"]>;
  try {
    outcome = ctx.files.editAtomically(paths.settings, (before) => {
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
        ctx.stateDir,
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
  const fields: Record<string, unknown> = {
    preSha256,
    postSha256: sha256(post),
    backupPath: before.bytes === null ? null : backupPath,
    settingsWasAbsent: before.bytes === null,
    claudeDirCreated,
    events: events.map((e) => e.event),
    mcpServerAdded: false,
    allowRuleAdded: ruleAdded,
    claudeBin: state.claudeBin,
  };
  // A re-install over our own last write keeps pointing at the first pre-install bytes, and
  // keeps what the first install added.
  const previous = claudeManifestOf(ctx.manifest);
  const carried = previous !== null && preSha256 !== null && previous.postSha256 === preSha256;
  if (previous && carried) {
    fields.preSha256 = previous.preSha256;
    fields.backupPath = previous.backupPath;
    fields.settingsWasAbsent = previous.settingsWasAbsent;
    fields.claudeDirCreated = previous.claudeDirCreated;
  }
  // The rule our earlier install added stays ours while that install is still in place, even
  // when settings.json changed since our last write (else uninstall would leave it behind).
  if (previous?.allowRuleAdded && (carried || ourRuleInPlace)) fields.allowRuleAdded = true;
  // The MCP server lives outside settings.json: also kept while `mcp get` still shows ours.
  if (
    previous?.mcpServerAdded &&
    (carried || state.mcp === "ours" || state.mcp === "stale" || state.mcp === "dead")
  ) {
    fields.mcpServerAdded = true;
  }
  return fields;
}

export async function claudeInstall(
  ctx: SetupContext,
  state: ClaudeState,
  flags: SetupFlags,
  io: SetupInstallIo,
): Promise<void> {
  const paths = claudePaths(ctx);
  const inputs = claudeInputs(ctx);
  // Token and shim.
  try {
    writeTokenAndShim(ctx, paths, flags.rotateToken === true);
  } catch (error) {
    throw new SetupStepError("state dir", error instanceof Error ? error.message : String(error));
  }

  // Settings + backup + manifest fields.
  const fields = installSettings(ctx, paths, state);
  io.record(fields);
  const backupPath = fields.backupPath;
  io.out(
    `Settings: ${paths.settings} now holds ${(fields.events as string[]).length} agent-hub hook group(s)` +
      ` and the ${SHARE_ALLOW_RULE} allow rule` +
      `${typeof backupPath === "string" ? `; backup ${backupPath}` : ""}.\n`,
  );

  // The user-scope MCP server, through the CLI (never by editing ~/.claude.json).
  if (state.mcp === "ours") {
    io.out("MCP server: agent-hub is already registered for this checkout.\n");
    return;
  }
  const bin = state.claudeBin ?? resolveClaudeBin(ctx);
  if (bin === null) {
    throw new SetupStepError("MCP server", "claude was not found (set claudeBin in config.json)");
  }
  if (state.mcp === "stale" || state.mcp === "dead") {
    const removed = await mcpRemove(mcpEnv(ctx), bin);
    if (!removed.ok) {
      throw new SetupStepError(
        "MCP server",
        `claude mcp remove agent-hub (the entry at another place) exited ${removed.code}${removed.stderr ? `: ${removed.stderr}` : ""}`,
      );
    }
  }
  const added = await mcpAdd(mcpEnv(ctx), bin);
  if (!added.ok) {
    throw new SetupStepError(
      "MCP server",
      `claude mcp add exited ${added.code}${added.stderr ? `: ${added.stderr}` : ""}`,
    );
  }
  io.record({ ...fields, mcpServerAdded: true });
  io.out(`MCP server: agent-hub added at user scope (${inputs.mcpShareMain}).\n`);
}
