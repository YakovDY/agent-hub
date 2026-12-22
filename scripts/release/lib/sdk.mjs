/**
 * FB-105: a release leaves the Agent SDK out. Here: the pin that `bundle.json` carries in its
 * place, and the check that no archive holds the package.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readZip } from "./zip.mjs";

export const SDK_PACKAGE = "@anthropic-ai/claude-agent-sdk";
/** The hub's packages that depend on the SDK: they must name the version the lockfile holds. */
export const SDK_USERS = ["provider-claude", "session-host"];
/** The SDK itself and its platform packages (a `claude` of their own). */
export const SDK_NAME = /claude-agent-sdk/i;

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Name, version and SHA-512 from the lockfile of the tree that is built. */
export function sdkPin(repo) {
  const entries = readJson(join(repo, "package-lock.json")).packages ?? {};
  const locked = entries[`node_modules/${SDK_PACKAGE}`];
  if (!locked?.version || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(locked.integrity ?? "")) {
    throw new Error(`package-lock.json has no version and SHA-512 for ${SDK_PACKAGE}`);
  }
  for (const [key, entry] of Object.entries(entries)) {
    if (key.endsWith(`/node_modules/${SDK_PACKAGE}`) && entry.version !== locked.version) {
      throw new Error(`package-lock.json has a second ${SDK_PACKAGE} (${entry.version}) at ${key}`);
    }
  }
  for (const name of SDK_USERS) {
    const named = readJson(join(repo, "packages", name, "package.json")).dependencies?.[
      SDK_PACKAGE
    ];
    if (named !== locked.version) {
      throw new Error(
        `packages/${name} names ${SDK_PACKAGE} ${named ?? "(none)"}, package-lock.json has ${locked.version}`,
      );
    }
  }
  return { name: SDK_PACKAGE, version: locked.version, integrity: locked.integrity };
}

/** The entries of an archive (`.zip` or `.tar.gz`) whose path names the SDK. */
export function sdkPaths(archive) {
  let names;
  if (archive.endsWith(".zip")) {
    names = [...readZip(readFileSync(archive)).keys()];
  } else {
    const r = spawnSync("tar", ["-tzf", archive], { encoding: "utf8", maxBuffer: 1 << 28 });
    if (r.error || r.status !== 0) {
      throw new Error(`cannot list ${archive}: ${r.error?.message ?? r.stderr.trim()}`);
    }
    names = r.stdout.split("\n").filter(Boolean);
  }
  if (names.length === 0) throw new Error(`${archive} holds nothing`);
  return names.filter((name) => SDK_NAME.test(name));
}
