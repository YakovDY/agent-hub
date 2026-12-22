#!/usr/bin/env node
// npm run release:build -- [--version x.y.z] [--commit rev] [--platform a,b] [--out dir] [--no-sign]
//                          [--allow-dirty] [--skip-build]
// Bundles, manifest.json and manifest.sig for each platform (FB-98 D2).
//
// A signed build is made from a clean `git worktree --detach` of the commit, with its own `npm ci`
// and its own `dist`, so the caller's tree does not matter. `--allow-dirty` and `--skip-build`
// build from the live checkout for tests and smoke runs and never sign.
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
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { makeTarGz, makeZip } from "./lib/archive.mjs";
import { settingsFingerprint } from "./lib/fingerprint.mjs";
import { loadSigningKey, publicRaw, signBytes } from "./lib/keys.mjs";
import { manifestText } from "./lib/manifest-text.mjs";
import { fetchNode } from "./lib/node-dist.mjs";
import { productionProblems, stageVersion } from "./lib/stage.mjs";
import { log, run, sha256File } from "./lib/util.mjs";

const REPO = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const DEFAULT_PLATFORMS = ["darwin-arm64", "win32-x64", "linux-x64", "linux-arm64"];
const NEEDED = [
  "platform",
  "contract",
  "core",
  "cli",
  "provider-claude",
  "provider-remote-core",
  "session-host",
  "mcp-share",
  "hook-shim",
];
const shell = process.platform === "win32";

/** Production dependencies of some workspaces, installed from the lockfile into `into`. */
export function installDeps(repo, into, names = NEEDED) {
  const root = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  cpSync(join(repo, "package-lock.json"), join(into, "package-lock.json"));
  writeFileSync(join(into, "package.json"), readFileSync(join(repo, "package.json")));
  // Every workspace manifest, so the lockfile matches; only the named ones are installed.
  for (const w of root.workspaces) {
    mkdirSync(join(into, w), { recursive: true });
    cpSync(join(repo, w, "package.json"), join(into, w, "package.json"));
  }
  const filter = names.flatMap((n) => ["-w", `@agent-hub/${n}`]);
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
    { cwd: into, shell },
  );
}

/** The default preparation of a source tree: all dependencies, then the build. */
async function prepareTree(src) {
  log("npm ci");
  run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: src, shell });
  log("npm run build");
  run("npm", ["run", "build"], { cwd: src, stdio: "inherit", shell });
}

/** The start kit of an own interface, built by the source tree itself with the release version. */
export function buildKit(src, version, out) {
  run(
    process.execPath,
    [join(src, "packages/client/scripts/build-kit.ts"), "--version", version, "--out", out],
    { cwd: src },
  );
}

const loadTs = (root, file) =>
  import(pathToFileURL(join(root, "packages/platform/src", file)).href);

export async function buildRelease(options = {}) {
  const repo = options.repo ?? REPO;
  const live = Boolean(options.allowDirty || options.skipBuild);
  const unsigned = live || Boolean(options.noSign);
  const git = (...args) => run("git", ["-C", repo, ...args]).trim();
  const commit = git("rev-parse", `${options.commit ?? "HEAD"}^{commit}`);
  const mtimeMs = Number(git("show", "-s", "--format=%ct", commit)) * 1000;
  // `signKey: null` means none (tests); only an absent option reads the release home.
  const signKey = unsigned
    ? null
    : options.signKey === undefined
      ? loadSigningKey()
      : options.signKey;
  if (!unsigned && signKey === null) {
    throw new Error("no signing key: run `npm run release:keys` once, or pass --no-sign");
  }

  const t0 = Date.now();
  const work = mkdtempSync(join(tmpdir(), "agent-hub-release-"));
  let worktree = null;
  try {
    let src = repo;
    if (live) {
      log(`building the live checkout (unsigned), HEAD ${commit}`);
      if (!options.skipBuild) run("npm", ["run", "build"], { cwd: repo, stdio: "inherit", shell });
    } else {
      worktree = join(work, "src");
      log(`building commit ${commit} in a clean worktree`);
      git("worktree", "add", "--detach", worktree, commit);
      src = worktree;
      await (options.prepare ?? prepareTree)(src);
    }
    const platformRoot = options.platformRoot ?? src;
    const manifestApi = await loadTs(platformRoot, "release-manifest.ts");
    const version =
      options.version ?? JSON.parse(readFileSync(join(src, "package.json"), "utf8")).version;
    if (manifestApi.parseVersion(version) === null)
      throw new Error(`"${version}" is not a semver version`);
    let keys = [];
    if (!unsigned) {
      keys =
        options.publicKeys ?? (await loadTs(platformRoot, "release-keys.ts")).RELEASE_PUBLIC_KEYS;
      if (keys.length < 2) {
        throw new Error("release-keys.ts of this commit lists fewer than two public keys");
      }
      if (!keys.includes(publicRaw(signKey))) {
        throw new Error("the signing key's public half is not in release-keys.ts of this commit");
      }
    }

    let depsDir = options.depsDir;
    let webDeps = options.webDepsDir;
    if (!depsDir) {
      depsDir = join(work, "deps");
      mkdirSync(depsDir);
      log("installing production dependencies");
      installDeps(src, depsDir);
    }
    if (!webDeps && !options.depsDir) {
      webDeps = join(work, "deps-web");
      mkdirSync(webDeps);
      log("installing the web client's dependencies (licences only)");
      installDeps(src, webDeps, ["web"]);
    }
    const problems = productionProblems(join(depsDir, "node_modules"));
    if (problems.length > 0) {
      throw new Error(
        `the production dependencies cannot go in a bundle:\n  ${problems.join("\n  ")}`,
      );
    }

    const settings = await (options.fingerprint ?? settingsFingerprint)(src);
    const out = resolve(options.out ?? join(repo, "dist", "release"));
    mkdirSync(out, { recursive: true });
    // Old signed files must not outlive a failed build: they are removed now and written last.
    rmSync(join(out, "manifest.json"), { force: true });
    rmSync(join(out, "manifest.sig"), { force: true });

    const kitDir = join(work, "kit");
    log("building the start kit of an own interface");
    await (options.kit ?? buildKit)(src, version, kitDir);

    const platforms = options.platforms ?? DEFAULT_PLATFORMS;
    const files = [];
    const report = [];
    for (const platform of platforms) {
      const started = Date.now();
      const node = await (options.nodeProvider ?? fetchNode)(platform, { extractTo: work });
      const stageRoot = join(work, `stage-${platform}`);
      stageVersion({
        repo: src,
        depsDir,
        root: stageRoot,
        version,
        platform,
        commit,
        node,
        mtimeMs,
        packages: options.packages,
        settings,
        kitDir,
        licenseDirs: webDeps ? [join(webDeps, "node_modules")] : [],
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
      ...(unsigned ? { unsigned: true } : {}),
      settings,
      files,
    };
    const bytes = Buffer.from(manifestText(manifest));
    manifestApi.parseManifest(bytes);
    writeFileSync(join(out, "manifest.json"), bytes);
    if (signKey !== null) {
      const signature = signBytes(bytes, signKey);
      // The exact bytes just written must open with the keys the commit ships.
      manifestApi.openManifest(readFileSync(join(out, "manifest.json")), signature, keys);
      writeFileSync(join(out, "manifest.sig"), `${signature}\n`);
    }
    log(
      `done in ${(Date.now() - t0) / 1000} s: ${out} (${unsigned ? "unsigned" : "signed"}, ${commit})`,
    );
    return { out, manifest, report, commit };
  } finally {
    if (worktree) {
      try {
        run("git", ["-C", repo, "worktree", "remove", "--force", worktree]);
      } catch {
        // removed with the temp folder below; the prune drops its record
      }
    }
    rmSync(work, { recursive: true, force: true });
    if (worktree) {
      try {
        run("git", ["-C", repo, "worktree", "prune"]);
      } catch {
        // nothing to prune
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      version: { type: "string" },
      commit: { type: "string" },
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
      commit: values.commit,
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
