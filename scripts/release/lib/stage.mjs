/** Lays out one version folder exactly as the install design says: real folders, no links. */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { collectLicenses, licensesText, listPackages } from "./licenses.mjs";
import { walk } from "./util.mjs";

/** The hub's packages in the bundle and the non-`dist` files each needs at run time. */
export const BUNDLE_PACKAGES = [
  { name: "platform" },
  { name: "contract" },
  { name: "core", extra: ["migrations", "fixtures"] },
  { name: "cli", extra: ["bin"] },
  { name: "provider-claude", extra: ["src/supported-versions.json"] },
  { name: "session-host" },
  { name: "mcp-share" },
  {
    name: "hook-shim",
    dist: false,
    extra: ["agent-hub-hook", "agent-hub-hook.mjs", "events.json"],
  },
  { name: "web" },
];

const SKIP = /\.(map|d\.ts|d\.mts|d\.cts|tsbuildinfo)$|(^|\/)\.DS_Store$/;

/** Copies `src` (a file or a folder) to `dst`; refuses links; leaves out maps, types and build info. */
export function copyTree(src, dst) {
  const stat = lstatSync(src);
  if (stat.isSymbolicLink()) throw new Error(`a link inside the bundle: ${src}`);
  if (stat.isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const name of readdirSync(src)) {
      if (SKIP.test(name)) continue;
      copyTree(join(src, name), join(dst, name));
    }
  } else if (!SKIP.test(src)) {
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    chmodSync(dst, stat.mode & 0o100 ? 0o755 : 0o644);
  }
}

/** What in the production dependencies the bundle cannot carry: native files, install scripts. */
export function productionProblems(modulesDir) {
  const problems = [];
  for (const { pkg } of listPackages(modulesDir)) {
    const scripts = pkg.scripts ?? {};
    if (scripts.preinstall || scripts.install || scripts.postinstall || pkg.gypfile) {
      problems.push(`${pkg.name}@${pkg.version} has an install script`);
    }
  }
  for (const item of walk(modulesDir)) {
    if (item.stat.isFile() && /\.node$/.test(item.rel)) problems.push(`native file ${item.rel}`);
  }
  return problems;
}

/** Licences of every package under the folders, one entry per name and version. */
function allLicenses(dirs) {
  const seen = new Map();
  for (const dir of dirs) {
    for (const p of collectLicenses(dir)) seen.set(`${p.name}@${p.version}`, p);
  }
  return [...seen.values()].sort((a, b) => (a.name + a.version < b.name + b.version ? -1 : 1));
}

/**
 * Builds `<root>/<version>/` for `platform`. `depsDir` holds `node_modules` with the
 * production dependencies; `node` is `{binary, license, version}`; `licenseDirs` are further
 * `node_modules` folders whose packages are compiled in (the web client's), licences only.
 */
export function stageVersion({
  repo,
  depsDir,
  root,
  version,
  platform,
  commit,
  node,
  mtimeMs,
  packages = BUNDLE_PACKAGES,
  licenseDirs = [],
  settings,
}) {
  const out = join(root, version);
  rmSync(out, { recursive: true, force: true });
  const modules = join(out, "node_modules");
  const exe = platform.startsWith("win32") ? "node.exe" : "node";
  const nodeDir = platform.startsWith("win32") ? join(out, "node") : join(out, "node", "bin");
  mkdirSync(nodeDir, { recursive: true });
  copyFileSync(node.binary, join(nodeDir, exe));
  chmodSync(join(nodeDir, exe), 0o755);
  copyFileSync(node.license, join(out, "node", "LICENSE"));

  const sourceModules = join(depsDir, "node_modules");
  for (const name of readdirSync(sourceModules)) {
    if (name.startsWith(".") || name === "@agent-hub") continue;
    copyTree(join(sourceModules, name), join(modules, name));
  }
  for (const { name, dist = true, extra = [] } of packages) {
    const from = join(repo, "packages", name);
    const to = join(modules, "@agent-hub", name);
    for (const part of ["package.json", ...(dist ? ["dist"] : []), ...extra]) {
      const source = join(from, part);
      if (!existsSync(source)) throw new Error(`packages/${name}/${part} is missing; build first`);
      copyTree(source, join(to, part));
    }
  }

  writeFileSync(
    join(out, "bundle.json"),
    `${JSON.stringify({ schema: 1, version, platform, commit, node: node.version, settings }, null, 2)}\n`,
  );
  writeFileSync(
    join(out, "THIRD-PARTY-LICENSES.txt"),
    licensesText(allLicenses([modules, ...licenseDirs]), node.license, node.version),
  );

  for (const item of [{ abs: out }, ...walk(out)]) {
    utimesSync(item.abs, mtimeMs / 1000, mtimeMs / 1000);
  }
  const bad = walk(out).filter(
    (i) => i.stat.isSymbolicLink() || /\.(map|d\.ts|tsbuildinfo)$/.test(i.rel),
  );
  if (bad.length > 0)
    throw new Error(`unwanted files in the bundle: ${bad.map((b) => b.rel).join(", ")}`);
  return out;
}
