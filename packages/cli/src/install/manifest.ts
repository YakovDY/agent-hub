/**
 * `install-manifest.json` (0600): what uninstall needs to undo the install. The file is flat:
 * the generic keys below plus the keys each connected plugin's setup records (FB-49 P10);
 * the CLI validates only its own keys and hands the whole record to the setups.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultPackages } from "@agent-hub/core/internal/config-defaults";
import type { ServiceKind } from "@agent-hub/platform/service";

/** The keys the CLI writes itself; a setup's fields must not use them. */
export const GENERIC_MANIFEST_KEYS = [
  "version",
  "installedAt",
  "plistPath",
  "label",
  "setups",
  "service",
  /** The settings fingerprint of the bundle that installed (absent: not recorded). */
  "settings",
] as const;

/** What starts the core by itself: the manager's kind and its definition file. */
export interface ManifestService {
  kind: ServiceKind;
  path: string;
  /** The port offset the service was installed with; absent in older manifests. */
  portOffset?: number;
}

const SERVICE_KINDS: readonly string[] = [
  "launchd",
  "task-scheduler",
  "systemd-user",
  "wsl-task",
] satisfies ServiceKind[];

export interface InstallManifest {
  /** agent-hub version that wrote it. */
  version: string;
  installedAt: string;
  /** Only a launchd install writes it (an older build can then uninstall); else null. */
  plistPath: string | null;
  label: string;
  /**
   * `service {kind, path}`; a manifest from before X9 has only `plistPath` and reads as launchd.
   */
  service: ManifestService;
  /**
   * The package specifiers whose setups wrote fields into this manifest. A manifest from before
   * P10 has none listed and counts as Claude's alone (the flat form it always had).
   */
  setups: string[];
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
    typeof m.label !== "string"
  ) {
    return null;
  }
  const plistPath = typeof m.plistPath === "string" ? m.plistPath : null;
  const recorded = m.service as
    | { kind?: unknown; path?: unknown; portOffset?: unknown }
    | null
    | undefined;
  const service: ManifestService | null =
    typeof recorded === "object" &&
    recorded !== null &&
    typeof recorded.kind === "string" &&
    SERVICE_KINDS.includes(recorded.kind) &&
    typeof recorded.path === "string"
      ? {
          kind: recorded.kind as ServiceKind,
          path: recorded.path,
          ...(typeof recorded.portOffset === "number" &&
          Number.isInteger(recorded.portOffset) &&
          recorded.portOffset >= 0
            ? { portOffset: recorded.portOffset }
            : {}),
        }
      : plistPath === null
        ? null
        : { kind: "launchd", path: plistPath };
  if (service === null) return null;
  return {
    version: m.version,
    installedAt: m.installedAt,
    plistPath,
    label: m.label,
    service,
    setups: Array.isArray(m.setups)
      ? m.setups.filter((entry): entry is string => typeof entry === "string")
      : defaultPackages(),
    record: m,
  };
}

/** The settings fingerprint a bundle folder carries in its `bundle.json`, or null (not recorded). */
export function readBundleSettings(dir: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, "bundle.json"), "utf8")) as {
      settings?: unknown;
    };
    return typeof raw.settings === "string" && raw.settings !== "" ? raw.settings : null;
  } catch {
    return null;
  }
}

/** The fingerprint the last install recorded, or null (a checkout, or an older install). */
export function installedSettings(manifest: InstallManifest | null): string | null {
  const value = manifest?.record.settings;
  return typeof value === "string" && value !== "" ? value : null;
}
