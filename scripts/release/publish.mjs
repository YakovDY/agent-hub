#!/usr/bin/env node
// npm run release:publish -- [--out dir] [--yes]: the tag and the GitHub release with the archives,
// manifest.json, manifest.sig and the installer scripts when they exist. Needs `gh`, signed in.
// Nothing is published before the signature, the manifest and every file check out, and an archive
// that carries the Agent SDK is never published (FB-105).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { sdkPaths } from "./lib/sdk.mjs";

const REPO = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const REQUIRED_PLATFORMS = ["darwin-arm64", "win32-x64", "linux-x64", "linux-arm64"];

const gh = (args, cwd) => spawnSync("gh", args, { encoding: "utf8", cwd });
const load = (repo, file) => import(pathToFileURL(join(repo, "packages/platform/src", file)).href);

/** Returns the process exit code; prints what it does. `keys` overrides the repository's list (tests). */
export async function publish({
  out = join(REPO, "dist", "release"),
  yes = false,
  repo = REPO,
  keys,
} = {}) {
  const say = (text) => console.log(text);
  const manifestPath = join(out, "manifest.json");
  const sigPath = join(out, "manifest.sig");
  if (!existsSync(manifestPath) || !existsSync(sigPath)) {
    say(`No signed manifest in ${out}. Run: npm run release:build`);
    return 1;
  }
  const api = await load(repo, "release-manifest.ts");
  const publicKeys = keys ?? (await load(repo, "release-keys.ts")).RELEASE_PUBLIC_KEYS;
  let manifest;
  try {
    manifest = api.openManifest(
      readFileSync(manifestPath),
      readFileSync(sigPath, "utf8"),
      publicKeys,
    );
  } catch (error) {
    say(`Refusing to publish: ${error.message}`);
    return 1;
  }
  const missing = REQUIRED_PLATFORMS.filter((p) => !api.fileForPlatform(manifest, p));
  if (missing.length > 0) {
    say(`Refusing to publish: the manifest has no file for ${missing.join(", ")}`);
    return 1;
  }
  const assets = [];
  for (const file of manifest.files) {
    const path = join(out, file.name);
    const problem = await api.checkFile(path, file);
    if (problem !== null) {
      say(`Refusing to publish: ${file.name}: ${problem}`);
      return 1;
    }
    let carried;
    try {
      carried = sdkPaths(path);
    } catch (error) {
      say(`Refusing to publish: ${error.message}`);
      return 1;
    }
    say(`${file.name}: ${carried.length === 0 ? "no Agent SDK inside" : "holds the Agent SDK"}`);
    if (carried.length > 0) {
      say(`Refusing to publish: ${file.name} holds ${carried[0]} (${carried.length} such paths)`);
      return 1;
    }
    assets.push(path);
  }
  assets.push(manifestPath, sigPath);
  for (const name of ["install.sh", "install.ps1"]) {
    const found = [join(out, name), join(repo, "scripts", "install", name)].find(existsSync);
    if (found) assets.push(found);
  }
  const tag = `v${manifest.version}`;

  const version = gh(["--version"], repo);
  if (version.error || version.status !== 0) {
    say("`gh` is not installed. Install it (https://cli.github.com), then run: gh auth login");
    say(`Or by hand: gh release create ${tag} --target ${manifest.commit} ${assets.join(" ")}`);
    return 1;
  }
  if (gh(["auth", "status"], repo).status !== 0) {
    say("`gh` is not signed in. Run: gh auth login");
    return 1;
  }
  say(`Release ${tag} at commit ${manifest.commit.slice(0, 12)} with:`);
  for (const a of assets) say(`  ${a}`);
  if (!yes) {
    say("Nothing published. Run again with --yes to publish.");
    return 2;
  }
  if (gh(["release", "view", tag], repo).status === 0) {
    say(`${tag} already exists on GitHub; nothing changed.`);
    return 1;
  }
  const refs = gh(
    [
      "api",
      `repos/{owner}/{repo}/git/matching-refs/tags/${tag}`,
      "--jq",
      '.[] | .ref + " " + .object.sha',
    ],
    repo,
  );
  // The route answers by the beginning of the name: v1.0.0 also finds v1.0.0-rc.1.
  const tagged = (refs.status === 0 ? refs.stdout.split("\n") : [])
    .map((line) => line.trim().split(" "))
    .filter(([ref]) => ref === `refs/tags/${tag}`);
  if (tagged.some(([, sha]) => sha !== manifest.commit)) {
    say(`The tag ${tag} already exists on GitHub at another commit; nothing changed.`);
    return 1;
  }
  const isPre = manifest.version.includes("-");
  const created = gh(
    [
      "release",
      "create",
      tag,
      ...assets,
      // With the tag in place GitHub ignores the target, yet still asks the token for the
      // `workflow` scope when the workflows on the default branch have changed since.
      ...(tagged.length > 0 ? ["--verify-tag"] : ["--target", manifest.commit]),
      "--title",
      `agent-hub ${tag}`,
      "--notes",
      manifest.notes ?? "",
      ...(isPre ? ["--prerelease"] : []),
    ],
    repo,
  );
  if (created.status !== 0) {
    say(`gh release create failed: ${created.stderr.trim()}`);
    return 1;
  }
  say(created.stdout.trim());
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { out: { type: "string" }, yes: { type: "boolean" } } });
  process.exitCode = await publish({ out: values.out && resolve(values.out), yes: values.yes });
}
