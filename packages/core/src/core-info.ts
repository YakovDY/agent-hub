import { readFileSync } from "node:fs";
import type { CoreOs } from "@agent-hub/contract";
import { inWsl } from "@agent-hub/platform/tailscale";

export interface CoreInfo {
  coreVersion: string;
  minClientVersion: string;
}

/** Versions from `packages/core/package.json`, from both `src/` and `dist/`. */
export function readCoreInfo(
  packageJsonUrl: URL = new URL("../package.json", import.meta.url),
): CoreInfo {
  const pkg = JSON.parse(readFileSync(packageJsonUrl, "utf8")) as {
    version: string;
    agentHub?: { minClientVersion?: string };
  };
  return {
    coreVersion: pkg.version,
    minClientVersion: pkg.agentHub?.minClientVersion ?? pkg.version,
  };
}

/** FB-96: the OS the core runs on; a Linux core inside a WSL distro is `wsl`. */
export function coreOs(platform: string = process.platform, wsl: boolean = inWsl()): CoreOs {
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  return wsl ? "wsl" : "linux";
}
