import { readFileSync } from "node:fs";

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
