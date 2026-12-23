/** Lays out one version folder exactly as the install design says: real folders, no links. */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { collectLicenses, licensesText, listPackages } from "./licenses.mjs";
import { SDK_NAME, sdkPin } from "./sdk.mjs";
import { walk } from "./util.mjs";

/**
 * The hub's packages in the bundle and the non-`dist` files each needs at run time. `client` is not
 * one: nothing in the bundle runs it (the web client has it compiled in).
 */
export const BUNDLE_PACKAGES = [
  { name: "platform" },
  { name: "contract" },
  { name: "core", extra: ["migrations", "fixtures"] },
  { name: "cli", extra: ["bin"] },
  { name: "provider-claude", extra: ["src/supported-versions.json"] },
  { name: "provider-remote-core" },
  { name: "session-host" },
  { name: "mcp-share" },
  {
    name: "hook-shim",
    dist: false,
    extra: ["agent-hub-hook", "agent-hub-hook.mjs", "events.json"],
  },
  { name: "web" },
];

/** The start kit of an own interface (FB-106), and the only declaration files a bundle carries. */
export const KIT_DIR = "interface-kit";
const KIT_TYPES = `${KIT_DIR}/client/types/`;
const KIT_FILES = [
  "README.md",
  "AGENTS.md",
  "CLAUDE.md",
  "LICENSE",
  "LICENSES.txt",
  "reference/reference.md",
  "reference/openapi.json",
  "site/index.html",
  "site/hub-client.js",
  "client/package.json",
  "client/hub-client.js",
  "client/types/client/index.d.ts",
];

/**
 * The invented agents of `agent-hub interface try` (FB-106): the reference plugin and its fake
 * agent, outside `node_modules` so that nothing takes them for a plugin of the hub and Node can
 * run them as TypeScript.
 */
export const DEMO_DIR = "interface-try-invented-agents";
const DEMO_FILES = ["plugin.ts", "fake-agent.ts"];

function copyDemo(repo, to) {
  mkdirSync(to, { recursive: true });
  for (const file of DEMO_FILES) {
    const from = join(repo, "examples", "provider-reference", file);
    if (!existsSync(from)) throw new Error(`examples/provider-reference/${file} is missing`);
    copyFileSync(from, join(to, file));
    chmodSync(join(to, file), 0o644);
  }
}

/** Copies the built kit as it is, after a check that it is whole and of this version. */
function copyKit(from, to, version) {
  for (const file of KIT_FILES) {
    if (!existsSync(join(from, file))) throw new Error(`the start kit has no ${file}`);
  }
  const built = JSON.parse(readFileSync(join(from, "client/package.json"), "utf8")).version;
  if (built !== version) throw new Error(`the start kit is of ${built}, the release of ${version}`);
  for (const item of walk(from)) {
    const target = join(to, item.rel);
    if (item.stat.isDirectory()) mkdirSync(target, { recursive: true });
    else if (!item.stat.isFile()) throw new Error(`a link inside the kit: ${item.rel}`);
    else {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(item.abs, target);
      chmodSync(target, 0o644);
    }
  }
}

const SKIP = /\.(map|d\.ts|d\.mts|d\.cts|tsbuildinfo)$|(^|\/)\.DS_Store$/;

/** Folders of a dependency that hold only its own tests and fixtures (some with non-ASCII names). */
const TEST_DIRS = new Set(["test", "tests", "__tests__"]);

/**
 * Copies `src` (a file or a folder) to `dst`; refuses links; leaves out maps, types and build
 * info. With `skipTests`, folders named `test`, `tests` or `__tests__` below `src` stay behind.
 * `without` is one folder or file below `src` that stays behind as a whole.
 */
export function copyTree(src, dst, { skipTests = false, without } = {}) {
  if (src === without) return;
  const stat = lstatSync(src);
  if (stat.isSymbolicLink()) throw new Error(`a link inside the bundle: ${src}`);
  if (stat.isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const name of readdirSync(src)) {
      if (SKIP.test(name)) continue;
      const from = join(src, name);
      if (skipTests && TEST_DIRS.has(name) && lstatSync(from).isDirectory()) continue;
      copyTree(from, join(dst, name), { skipTests, without });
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
 * `kitDir` holds the built start kit of this version, copied to `interface-kit/`; the invented
 * agents of `interface try` go to `DEMO_DIR`. The Agent SDK is
 * left out (FB-105): `bundle.json` pins the version and hash that the user's computer fetches from
 * npm.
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
  kitDir,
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

  const pin = sdkPin(repo);
  const sourceModules = join(depsDir, "node_modules");
  const without = join(sourceModules, ...pin.name.split("/"));
  for (const name of readdirSync(sourceModules)) {
    if (name.startsWith(".") || name === "@agent-hub") continue;
    copyTree(join(sourceModules, name), join(modules, name), { skipTests: true, without });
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

  if (!kitDir) throw new Error("no start kit to put in the bundle");
  copyKit(kitDir, join(out, KIT_DIR), version);
  copyDemo(repo, join(out, DEMO_DIR));

  writeFileSync(
    join(out, "bundle.json"),
    `${JSON.stringify({ schema: 1, version, platform, commit, node: node.version, settings, npm: [pin] }, null, 2)}\n`,
  );
  copyFileSync(join(repo, "LICENSE"), join(out, "LICENSE"));
  writeFileSync(
    join(out, "THIRD-PARTY-LICENSES.txt"),
    licensesText(
      allLicenses([modules, ...licenseDirs]).filter(
        (p) => !SDK_NAME.test(p.name) && !p.name.startsWith("@agent-hub/"),
      ),
      node.license,
      node.version,
      [pin],
    ),
  );

  const carried = walk(out).filter((i) => SDK_NAME.test(i.rel));
  if (carried.length > 0) {
    throw new Error(
      `the Agent SDK must not be in a bundle: ${carried
        .slice(0, 5)
        .map((i) => i.rel)
        .join(", ")}`,
    );
  }

  const odd = walk(out).filter((i) => !/^[\x20-\x7e]+$/.test(i.rel));
  if (odd.length > 0) {
    throw new Error(
      `file names that are not plain ASCII (Windows tools cannot unpack them): ${odd
        .slice(0, 10)
        .map((i) => JSON.stringify(i.rel))
        .join(", ")}${odd.length > 10 ? ` and ${odd.length - 10} more` : ""}`,
    );
  }
  for (const item of [{ abs: out }, ...walk(out)]) {
    utimesSync(item.abs, mtimeMs / 1000, mtimeMs / 1000);
  }
  const bad = walk(out).filter(
    (i) =>
      i.stat.isSymbolicLink() ||
      (/\.(map|d\.ts|tsbuildinfo)$/.test(i.rel) &&
        !(i.rel.startsWith(KIT_TYPES) && i.rel.endsWith(".d.ts"))),
  );
  if (bad.length > 0)
    throw new Error(`unwanted files in the bundle: ${bad.map((b) => b.rel).join(", ")}`);
  return out;
}
