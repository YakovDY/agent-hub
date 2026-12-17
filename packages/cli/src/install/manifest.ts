/**
 * `install-manifest.json` (0600): what uninstall needs to undo the install. The file is flat:
 * the generic keys below plus the keys each connected plugin's setup records (FB-49 P10);
 * the CLI validates only its own keys and hands the whole record to the setups.
 */
import { readFileSync } from "node:fs";

/** The keys the CLI writes itself; a setup's fields must not use them. */
export const GENERIC_MANIFEST_KEYS = ["version", "installedAt", "plistPath", "label"] as const;

export interface InstallManifest {
  /** agent-hub version that wrote it. */
  version: string;
  installedAt: string;
  plistPath: string;
  label: string;
  /** The whole flat record, for the setups (their keys included). */
  record: Record<string, unknown>;
}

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
    Array.isArray(m) ||
    typeof m.version !== "string" ||
    typeof m.installedAt !== "string" ||
    typeof m.plistPath !== "string" ||
    typeof m.label !== "string"
  ) {
    return null;
  }
  return {
    version: m.version,
    installedAt: m.installedAt,
    plistPath: m.plistPath,
    label: m.label,
    record: m,
  };
}
