/**
 * Lays out a hub bundle (FB-98 D1) from the built `packages/*\/dist` in a temp folder, the way
 * the release builder will: `<install root>/versions/<version>/` with `bundle.json`,
 * `node/bin/node`, our packages as real folders under `node_modules/@agent-hub/` and the
 * dependencies beside them. Test shortcut: each dependency is a link to the checkout's copy and
 * `node` links to the running one. The helper copies only what the product reads at run time.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { detectLayout, type Layout, switchCurrent } from "@agent-hub/platform/layout";
import { defaultInstallContext, type InstallContext, REPO_ROOT } from "../src/install/context.ts";

/** What each package contributes besides `package.json` (paths relative to the package). */
const PACKAGE_FILES: Record<string, string[]> = {
  cli: ["dist", "bin"],
  contract: ["dist"],
  core: ["dist", "migrations", "fixtures"],
  "hook-shim": ["agent-hub-hook", "agent-hub-hook.mjs", "events.json"],
  "mcp-share": ["dist"],
  platform: ["dist"],
  "provider-claude": ["dist", join("src", "supported-versions.json")],
  "session-host": ["dist"],
  web: ["dist"],
};

/** Whether every piece the bundle needs is built in this checkout. */
export function builtForBundle(): boolean {
  return Object.entries(PACKAGE_FILES).every(([name, files]) =>
    files.every((file) => existsSync(join(REPO_ROOT, "packages", name, file))),
  );
}

export interface AssembledBundle {
  installRoot: string;
  version: string;
  /** `<install root>/versions/<version>`. */
  dir: string;
  /** The file a module of this bundle has (its layout is detected from it). */
  contextFile: string;
}

export function assembleBundle(
  installRoot: string,
  version: string,
  extra: Record<string, unknown> = {},
): AssembledBundle {
  const dir = join(installRoot, "versions", version);
  mkdirSync(join(dir, "node", "bin"), { recursive: true });
  writeFileSync(
    join(dir, "bundle.json"),
    `${JSON.stringify({
      schema: 1,
      version,
      platform: process.platform,
      commit: "test",
      node: process.version,
      ...extra,
    })}\n`,
  );
  symlinkSync(process.execPath, join(dir, "node", "bin", "node"));
  const modules = join(dir, "node_modules");
  mkdirSync(join(modules, "@agent-hub"), { recursive: true });
  for (const entry of readdirSync(join(REPO_ROOT, "node_modules"))) {
    if (entry === "@agent-hub" || entry.startsWith(".")) continue;
    symlinkSync(join(REPO_ROOT, "node_modules", entry), join(modules, entry));
  }
  for (const [name, files] of Object.entries(PACKAGE_FILES)) {
    const from = join(REPO_ROOT, "packages", name);
    const to = join(modules, "@agent-hub", name);
    mkdirSync(to, { recursive: true });
    for (const file of ["package.json", ...files]) {
      mkdirSync(join(to, file, ".."), { recursive: true });
      cpSync(join(from, file), join(to, file), {
        recursive: true,
        filter: (path) => !path.endsWith(".tsbuildinfo"),
      });
    }
  }
  return {
    installRoot,
    version,
    dir,
    contextFile: join(modules, "@agent-hub", "cli", "dist", "install", "context.js"),
  };
}

export function bundleLayout(bundle: AssembledBundle): Layout {
  const layout = detectLayout(bundle.contextFile);
  if (layout.kind !== "bundle") throw new Error("the assembled folder is not seen as a bundle");
  return layout;
}

/** `ctx` with the paths of a bundle (stable ones through `current`); `current` is not touched. */
export function bundleContext(ctx: InstallContext, bundle: AssembledBundle): InstallContext {
  const { layout, repoRoot, packagesDir, nodePath, coreMain, cliBin } = defaultInstallContext(
    bundleLayout(bundle),
  );
  const { setupInputs: _fake, ...rest } = ctx;
  return { ...rest, layout, repoRoot, packagesDir, nodePath, coreMain, cliBin };
}

/** Points `current` at the bundle's version. */
export function activate(bundle: AssembledBundle): void {
  switchCurrent(bundle.installRoot, bundle.version);
}

export function removeBundles(installRoot: string): void {
  rmSync(installRoot, { recursive: true, force: true });
}
