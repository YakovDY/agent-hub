#!/usr/bin/env node
// npm run release:build -- [--version x.y.z] [--platform a,b] [--out dir] [--allow-dirty] [--no-sign] [--skip-build]
// Bundles, manifest.json and manifest.sig for each platform (FB-98 D2).
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { makeTarGz, makeZip } from "./lib/archive.mjs";
import { settingsFingerprint } from "./lib/fingerprint.mjs";
import { loadSigningKey, signBytes } from "./lib/keys.mjs";
import { fetchNode } from "./lib/node-dist.mjs";
import { productionProblems, stageVersion } from "./lib/stage.mjs";
import { log, run, sha256File } from "./lib/util.mjs";

const REPO = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const DEFAULT_PLATFORMS = ["darwin-arm64", "win32-x64", "linux-x64"];
const NEEDED = [
  "platform",
  "contract",
  "core",
  "cli",
  "provider-claude",
  "session-host",
  "mcp-share",
  "hook-shim",
];

/** Production dependencies of the packages the hub needs at run time, installed from the lockfile. */
export function installDeps(repo, into) {
  const root = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  cpSync(join(repo, "package-lock.json"), join(into, "package-lock.json"));
  writeFileSync(join(into, "package.json"), readFileSync(join(repo, "package.json")));
  // Every workspace manifest, so the lockfile matches; only the needed ones are installed.
  for (const w of root.workspaces) {
    mkdirSync(join(into, w), { recursive: true });
    cpSync(join(repo, w, "package.json"), join(into, w, "package.json"));
  }
  const filter = NEEDED.flatMap((n) => ["-w", `@agent-hub/${n}`]);
  run(
    "npm",
    [
      "ci",
      "--omit=dev",
      "--omit=optional",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      ...filter,
    ],
    { cwd: into, shell: process.platform === "win32" },
  );
}

export async function buildRelease(options = {}) {
  const repo = options.repo ?? REPO;
  const version =
    options.version ?? JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version;
  const platforms = options.platforms ?? DEFAULT_PLATFORMS;
  const out = resolve(options.out ?? join(repo, "dist", "release"));
  const git = (...args) => run("git", ["-C", repo, ...args]).trim();
  if (!options.allowDirty && git("status", "--porcelain") !== "") {
    throw new Error("the git tree is not clean; commit first or pass --allow-dirty");
  }
  const commit = git("rev-parse", "HEAD");
  const mtimeMs = Number(git("show", "-s", "--format=%ct", "HEAD")) * 1000;
  const signKey = options.noSign ? null : (options.signKey ?? loadSigningKey());
  if (!options.noSign && signKey === null) {
    throw new Error("no signing key: run `npm run release:keys` once, or pass --no-sign");
  }

  const t0 = Date.now();
  if (!options.skipBuild) {
    log("npm run build");
    run("npm", ["run", "build"], {
      cwd: repo,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
  }
  const work = mkdtempSync(join(tmpdir(), "agent-hub-release-"));
  try {
    let depsDir = options.depsDir;
    if (!depsDir) {
      depsDir = join(work, "deps");
      mkdirSync(depsDir);
      log("installing production dependencies");
      installDeps(repo, depsDir);
    }
    const problems = productionProblems(join(depsDir, "node_modules"));
    if (problems.length > 0)
      throw new Error(
        `the production dependencies cannot go in a bundle:\n  ${problems.join("\n  ")}`,
      );

    const settings = await (options.fingerprint ?? settingsFingerprint)(repo);
    mkdirSync(out, { recursive: true });
    const files = [];
    const report = [];
    for (const platform of platforms) {
      const started = Date.now();
      const node = await (options.nodeProvider ?? fetchNode)(platform);
      const stageRoot = join(work, `stage-${platform}`);
      stageVersion({
        repo,
        depsDir,
        root: stageRoot,
        version,
        platform,
        commit,
        node,
        mtimeMs,
        packages: options.packages,
      });
      const name = `agent-hub-${version}-${platform}.${platform.startsWith("win32") ? "zip" : "tar.gz"}`;
      const file = join(out, name);
      if (name.endsWith(".zip")) makeZip(stageRoot, version, file, mtimeMs);
      else await makeTarGz(stageRoot, version, file);
      rmSync(stageRoot, { recursive: true, force: true });
      const size = statSync(file).size;
      files.push({ platform, name, size, sha256: await sha256File(file) });
      report.push({ platform, name, size, seconds: (Date.now() - started) / 1000 });
      log(`${name}: ${size} bytes, ${(Date.now() - started) / 1000} s`);
    }

    const manifest = {
      schema: 1,
      version,
      commit,
      createdAt: new Date(mtimeMs).toISOString(),
      ...(options.notes ? { notes: options.notes } : {}),
      settings,
      files,
    };
    const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(out, "manifest.json"), bytes);
    if (signKey !== null)
      writeFileSync(join(out, "manifest.sig"), `${signBytes(bytes, signKey)}\n`);
    log(`done in ${(Date.now() - t0) / 1000} s: ${out}`);
    return { out, manifest, report };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      version: { type: "string" },
      platform: { type: "string" },
      out: { type: "string" },
      notes: { type: "string" },
      "allow-dirty": { type: "boolean" },
      "no-sign": { type: "boolean" },
      "skip-build": { type: "boolean" },
    },
  });
  try {
    await buildRelease({
      version: values.version,
      platforms: values.platform?.split(","),
      out: values.out,
      notes: values.notes,
      allowDirty: values["allow-dirty"],
      noSign: values["no-sign"],
      skipBuild: values["skip-build"],
    });
  } catch (error) {
    console.error(`release:build: ${error.message}`);
    process.exit(1);
  }
}
