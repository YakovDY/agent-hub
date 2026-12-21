// A tiny fake checkout with every file the bundle layout asks for, and a fake production install.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BUNDLE_PACKAGES } from "../../lib/stage.mjs";

export function put(path, text = "x", mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
}

export function tmp(prefix = "rel-test-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** `git init` with one commit at a fixed time; the tree is clean afterwards. */
export function fakeRepo(version = "1.2.3") {
  const repo = tmp("rel-repo-");
  put(join(repo, "package.json"), JSON.stringify({ name: "x", version }));
  for (const { name, dist = true, extra = [] } of BUNDLE_PACKAGES) {
    const dir = join(repo, "packages", name);
    put(
      join(dir, "package.json"),
      JSON.stringify({ name: `@agent-hub/${name}`, version: "0.0.0" }),
    );
    if (dist) {
      put(join(dir, "dist", "main.js"), `// ${name}`);
      put(join(dir, "dist", "main.js.map"), "{}");
      put(join(dir, "dist", "main.d.ts"), "export {}");
      put(join(dir, "dist", "x.tsbuildinfo"), "{}");
    }
    for (const e of extra) {
      put(join(dir, e), `extra ${e}`, e.includes("hook") && !e.endsWith("json") ? 0o755 : 0o644);
    }
  }
  const when = "2026-12-01T10:00:00Z";
  const git = (...a) =>
    spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], {
      encoding: "utf8",
      env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
    });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "x");
  return { repo, git };
}

export function fakeDeps(extra = {}) {
  const deps = tmp("rel-deps-");
  const m = join(deps, "node_modules");
  const pkg = (o) => JSON.stringify(o);
  put(
    join(m, "left-pad", "package.json"),
    pkg({ name: "left-pad", version: "1.0.0", license: "MIT" }),
  );
  put(join(m, "left-pad", "index.js"), "module.exports = 1");
  put(join(m, "left-pad", "index.js.map"), "{}");
  put(join(m, "left-pad", "LICENSE"), "MIT text");
  put(
    join(m, "@s", "pkg", "package.json"),
    pkg({ name: "@s/pkg", version: "2.0.0", license: "ISC" }),
  );
  put(join(m, ".package-lock.json"), "{}");
  mkdirSync(join(m, "@agent-hub"), { recursive: true });
  for (const [path, text] of Object.entries(extra)) put(join(m, path), text);
  return { deps, m };
}

export function fakeNode(platform = "darwin-arm64", options = {}) {
  const dir = tmp("rel-node-");
  void options;
  put(join(dir, "node"), `node for ${platform}`, 0o755);
  put(join(dir, "LICENSE"), "Node licence");
  return { binary: join(dir, "node"), license: join(dir, "LICENSE"), version: "26.0.0" };
}

export const link = (target, path) => symlinkSync(target, path);
