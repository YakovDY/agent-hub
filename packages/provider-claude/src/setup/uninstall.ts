/**
 * Claude's part of `agent-hub uninstall` (story 1.6; R8; AD-28; moved here by FB-49 P10):
 * restore `settings.json` (byte-exact when the manifest's post-install hash still matches, else
 * only the `agent-hub` groups are removed), and run `claude mcp remove --scope user agent-hub`
 * only when the manifest says install added the server (a failure is printed and uninstall goes
 * on); the share tool's allow rule goes with the byte-exact restore, or is stripped semantically
 * only when install added it.
 */
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SetupContext, SetupUninstallIo } from "@agent-hub/contract/provider/setup";
import { type ClaudePaths, claudePaths, mcpEnv, resolveClaudeBin } from "./inputs.ts";
import { removeEmptyDir, sha256 } from "./install.ts";
import { mcpRemove, SHARE_ALLOW_RULE } from "./mcp.ts";
import {
  formatSettings,
  hasBlock,
  isJsonObject,
  stripAllowRule,
  stripBlock,
} from "./settings-block.ts";
import { type ClaudeManifest, claudeManifestOf } from "./sources.ts";

/** True when the backup still holds the pre-install bytes and no agent-hub group. */
function backupRestorable(path: string, preSha256: string | null, shim: string): boolean {
  try {
    const bytes = readFileSync(path);
    if (sha256(bytes) !== preSha256) return false;
    return !hasBlock(JSON.parse(bytes.toString("utf8")), shim);
  } catch {
    return false; // unreadable: no exact restore
  }
}

/** True when an exact restore is possible for `current` bytes under `manifest`. */
function canRestoreExactly(
  manifest: ClaudeManifest | null,
  current: Buffer | null,
  viaLink: boolean,
  shim: string,
): manifest is ClaudeManifest {
  if (!manifest || current === null || sha256(current) !== manifest.postSha256) return false;
  if (manifest.settingsWasAbsent) return !viaLink;
  return (
    manifest.backupPath !== null && backupRestorable(manifest.backupPath, manifest.preSha256, shim)
  );
}

export function claudeUninstallPlan(
  ctx: SetupContext,
  raw: Record<string, unknown> | null,
): string[] {
  const paths = claudePaths(ctx);
  const manifest = claudeManifestOf(raw);
  const state = ctx.files.readState(paths.settings);
  const ruleAdded = manifest?.allowRuleAdded === true;
  const exact = canRestoreExactly(manifest, state.bytes, state.viaLink, paths.shim);
  const settingsLine =
    state.bytes === null
      ? "absent: nothing to restore"
      : exact
        ? manifest?.settingsWasAbsent
          ? "delete it (it was absent before install)"
          : `restore the pre-install bytes from ${manifest?.backupPath}`
        : ruleAdded
          ? `remove only the agent-hub hook groups and the ${SHARE_ALLOW_RULE} allow rule`
          : "remove only the agent-hub hook groups";
  return [
    `Settings: ${paths.settings} (${settingsLine})`,
    `MCP server: ${
      manifest?.mcpServerAdded
        ? `claude mcp remove --scope user agent-hub (with ${manifest.claudeBin ?? "claude"})`
        : "not added by install: leave"
    }`,
  ];
}

type SettingsOutcome = "absent" | "exact" | "deleted" | "semantic" | "no-block";

function restoreSettings(
  ctx: SetupContext,
  paths: ClaudePaths,
  manifest: ClaudeManifest | null,
): SettingsOutcome {
  let outcome = "absent" as SettingsOutcome;
  const ruleAdded = manifest?.allowRuleAdded === true;
  ctx.files.editAtomically(paths.settings, (before) => {
    if (before.bytes === null) {
      outcome = "absent";
      return null;
    }
    if (canRestoreExactly(manifest, before.bytes, before.viaLink, paths.shim)) {
      if (manifest.settingsWasAbsent) {
        outcome = "deleted";
        return { delete: true };
      }
      outcome = "exact";
      return { write: readFileSync(manifest.backupPath as string) };
    }
    const parsed: unknown = JSON.parse(before.bytes.toString("utf8"));
    if (!isJsonObject(parsed)) throw new Error(`${paths.settings} must hold a JSON object`);
    const stripped = stripBlock(parsed, paths.shim, { dropEmptied: true });
    // The allow rule goes only when install added it (a rule the user had stays).
    const rule = ruleAdded
      ? stripAllowRule(stripped.settings, SHARE_ALLOW_RULE)
      : { settings: stripped.settings, removed: false };
    if (stripped.removed === 0 && !rule.removed) {
      outcome = "no-block";
      return null;
    }
    outcome = "semantic";
    return { write: formatSettings(rule.settings) };
  });
  if (outcome === "deleted" && manifest?.claudeDirCreated) removeEmptyDir(dirname(paths.settings));
  return outcome;
}

export async function claudeUninstall(
  ctx: SetupContext,
  raw: Record<string, unknown> | null,
  io: SetupUninstallIo,
): Promise<void> {
  const paths = claudePaths(ctx);
  const manifest = claudeManifestOf(raw);

  // Settings.
  const outcome = restoreSettings(ctx, paths, manifest);
  const messages: Record<SettingsOutcome, string> = {
    absent: "absent; nothing to restore",
    exact: "restored exactly (byte-identical to before install)",
    deleted: "deleted (it did not exist before install)",
    semantic: "agent-hub entries removed, other changes kept (restored semantically)",
    "no-block": "holds no agent-hub hook group; left unchanged",
  };
  io.out(`Settings: ${paths.settings} ${messages[outcome]}.\n`);

  // The user-scope MCP server, only when install added it; a failure does not stop us.
  if (manifest?.mcpServerAdded) {
    let bin: string | null;
    try {
      bin = manifest.claudeBin ?? resolveClaudeBin(ctx);
    } catch {
      bin = null;
    }
    const removed =
      bin === null
        ? { ok: false, code: "ENOENT", stdout: "", stderr: "claude was not found" }
        : await mcpRemove(mcpEnv(ctx), bin);
    if (removed.ok) io.out("MCP server: agent-hub removed (user scope).\n");
    else {
      io.err(
        `agent-hub uninstall: claude mcp remove --scope user agent-hub exited ${removed.code}` +
          `${removed.stderr ? `: ${removed.stderr}` : ""}; remove it by hand.\n`,
      );
    }
  }
}
