// A tiny fake checkout with every file the bundle layout asks for, and a fake production install.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SDK_PACKAGE, SDK_USERS } from "../../lib/sdk.mjs";
import { BUNDLE_PACKAGES } from "../../lib/stage.mjs";

export const SDK_VERSION = "0.3.333";
export const SDK_INTEGRITY = `sha512-${"A".repeat(86)}==`;

/** The lockfile's part that the build reads. */
export const fakeLock = (version = SDK_VERSION) =>
  JSON.stringify({
    packages: { [`node_modules/${SDK_PACKAGE}`]: { version, integrity: SDK_INTEGRITY } },
  });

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
  put(join(repo, "LICENSE"), "the hub's licence");
  put(join(repo, "package-lock.json"), fakeLock());
  for (const { name, dist = true, extra = [] } of BUNDLE_PACKAGES) {
    const dir = join(repo, "packages", name);
    put(
      join(dir, "package.json"),
      JSON.stringify({
        name: `@agent-hub/${name}`,
        version: "0.0.0",
        ...(SDK_USERS.includes(name) ? { dependencies: { [SDK_PACKAGE]: SDK_VERSION } } : {}),
      }),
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
  for (const file of ["plugin.ts", "fake-agent.ts", "plugin.test.ts"]) {
    put(join(repo, "examples", "provider-reference", file), file);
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
  // Installed with the rest, left out of the bundle; its peers stay.
  put(
    join(m, "@anthropic-ai", "claude-agent-sdk", "package.json"),
    pkg({ name: SDK_PACKAGE, version: SDK_VERSION, license: "SEE LICENSE IN README.md" }),
  );
  put(join(m, "@anthropic-ai", "claude-agent-sdk", "sdk.mjs"), "export {}");
  put(
    join(m, "@anthropic-ai", "sdk", "package.json"),
    pkg({ name: "@anthropic-ai/sdk", version: "3.0.0", license: "Apache-2.0" }),
  );
  put(join(m, ".package-lock.json"), "{}");
  mkdirSync(join(m, "@agent-hub"), { recursive: true });
  for (const [path, text] of Object.entries(extra)) put(join(m, path), text);
  return { deps, m };
}

/** A built start kit of `version`, with the files the stage asks for. */
export function fakeKit(out, version) {
  for (const file of [
    "README.md",
    "AGENTS.md",
    "CLAUDE.md",
    "LICENSE",
    "LICENSES.txt",
    "reference/reference.md",
    "reference/openapi.json",
    "site/index.html",
    "site/hub-client.js",
    "client/hub-client.js",
    "client/types/client/index.d.ts",
  ]) {
    put(join(out, file), file);
  }
  put(join(out, "client/package.json"), JSON.stringify({ version }));
  return out;
}

export function fakeNode(platform = "darwin-arm64", options = {}) {
  const dir = tmp("rel-node-");
  void options;
  put(join(dir, "node"), `node for ${platform}`, 0o755);
  put(join(dir, "LICENSE"), "Node licence");
  return { binary: join(dir, "node"), license: join(dir, "LICENSE"), version: "26.0.0" };
}

export const link = (target, path) => symlinkSync(target, path);
