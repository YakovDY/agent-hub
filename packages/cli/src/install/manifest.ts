/** `install-manifest.json` (0600): what uninstall needs to restore `settings.json` exactly. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export interface InstallManifest {
  /** agent-hub version that wrote it. */
  version: string;
  installedAt: string;
  /** SHA-256 of `settings.json` before the first install; null when it was absent. */
  preSha256: string | null;
  /** SHA-256 of `settings.json` as this install left it. */
  postSha256: string;
  /** Byte copy of the pre-install file; null when it was absent. */
  backupPath: string | null;
  settingsWasAbsent: boolean;
  /** True when install created `~/.claude` (uninstall removes it again if empty). */
  claudeDirCreated: boolean;
  events: string[];
  plistPath: string;
  label: string;
  /** E02 story 6: install ran `claude mcp add --scope user agent-hub` (uninstall removes it). */
  mcpServerAdded: boolean;
  /** E02 story 6: install added the share tool's allow rule (uninstall strips it). */
  allowRuleAdded: boolean;
  /** The `claude` binary install used (uninstall runs `mcp remove` with it); null if none. */
  claudeBin: string | null;
}

export function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const isStringOrNull = (value: unknown) => value === null || typeof value === "string";

/** The manifest at `path`, or null when it is missing or not a valid manifest. */
export function readManifest(path: string): InstallManifest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  const m = raw as Record<string, unknown>;
  if (
    typeof m !== "object" ||
    m === null ||
    typeof m.version !== "string" ||
    typeof m.installedAt !== "string" ||
    !isStringOrNull(m.preSha256) ||
    typeof m.postSha256 !== "string" ||
    !isStringOrNull(m.backupPath) ||
    typeof m.settingsWasAbsent !== "boolean" ||
    !Array.isArray(m.events) ||
    typeof m.plistPath !== "string" ||
    typeof m.label !== "string"
  ) {
    return null;
  }
  return {
    version: m.version,
    installedAt: m.installedAt,
    preSha256: m.preSha256 as string | null,
    postSha256: m.postSha256,
    backupPath: m.backupPath as string | null,
    settingsWasAbsent: m.settingsWasAbsent,
    claudeDirCreated: m.claudeDirCreated === true,
    events: m.events.filter((e): e is string => typeof e === "string"),
    plistPath: m.plistPath,
    label: m.label,
    // Manifests written before E02 story 6 lack these: nothing was added then.
    mcpServerAdded: m.mcpServerAdded === true,
    allowRuleAdded: m.allowRuleAdded === true,
    claudeBin: typeof m.claudeBin === "string" && m.claudeBin.length > 0 ? m.claudeBin : null,
  };
}
