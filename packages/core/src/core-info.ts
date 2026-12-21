import { readFileSync } from "node:fs";
import type { CoreOs } from "@agent-hub/contract";
import { detectLayout, type Layout } from "@agent-hub/platform/layout";
import { inWsl } from "@agent-hub/platform/tailscale";

export interface CoreInfo {
  coreVersion: string;
  minClientVersion: string;
}

/**
 * Versions from `packages/core/package.json`, from both `src/` and `dist/`; in a bundle the
 * core's version is the bundle's (FB-98 D1).
 */
export function readCoreInfo(
  packageJsonUrl: URL = new URL("../package.json", import.meta.url),
  layout: Layout = detectLayout(import.meta.url),
): CoreInfo {
  const pkg = JSON.parse(readFileSync(packageJsonUrl, "utf8")) as {
    version: string;
    agentHub?: { minClientVersion?: string };
  };
  return {
    coreVersion: layout.version ?? pkg.version,
    minClientVersion: pkg.agentHub?.minClientVersion ?? pkg.version,
  };
}

/** FB-96: the OS the core runs on; a Linux core inside a WSL distro is `wsl`. */
export function coreOs(platform: string = process.platform, wsl: boolean = inWsl()): CoreOs {
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  return wsl ? "wsl" : "linux";
}
