#!/usr/bin/env node
import { spawnSync } from "node:child_process";
// npm run release:publish -- [--out dir] [--yes]: the tag and the GitHub release with the archives,
// manifest.json, manifest.sig and the installer scripts when they exist. Needs `gh`, signed in.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPO = resolve(fileURLToPath(new URL("../..", import.meta.url)));

const gh = (args, cwd) => spawnSync("gh", args, { encoding: "utf8", cwd });

/** Returns the process exit code; prints what it does. */
export function publish({ out = join(REPO, "dist", "release"), yes = false, repo = REPO } = {}) {
  const say = (text) => console.log(text);
  const manifestPath = join(out, "manifest.json");
  if (!existsSync(manifestPath) || !existsSync(join(out, "manifest.sig"))) {
    say(`No signed manifest in ${out}. Run: npm run release:build`);
    return 1;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const tag = `v${manifest.version}`;
  const assets = [];
  for (const file of manifest.files) {
    const path = join(out, file.name);
    if (!existsSync(path) || statSync(path).size !== file.size) {
      say(
        `${file.name} is missing or has another size than the manifest; run: npm run release:build`,
      );
      return 1;
    }
    assets.push(path);
  }
  assets.push(manifestPath, join(out, "manifest.sig"));
  for (const name of ["install.sh", "install.ps1"]) {
    const found = [join(out, name), join(repo, "scripts", "install", name)].find(existsSync);
    if (found) assets.push(found);
  }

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
  const created = gh(
    [
      "release",
      "create",
      tag,
      ...assets,
      "--target",
      manifest.commit,
      "--title",
      `agent-hub ${tag}`,
      "--notes",
      manifest.notes ?? "",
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
  process.exitCode = publish({ out: values.out && resolve(values.out), yes: values.yes });
}
