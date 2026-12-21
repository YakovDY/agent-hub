/** The official Node binaries: pinned in `node.json`, cached, checked by SHA-256 before use. */
import { createHash } from "node:crypto";
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { log, run, sha256File } from "./util.mjs";
import { readZip } from "./zip.mjs";

export const NODE_PIN_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "node.json");

export function readNodePin(path = NODE_PIN_FILE) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function cacheDir(env = process.env) {
  if (env.AGENT_HUB_RELEASE_CACHE) return env.AGENT_HUB_RELEASE_CACHE;
  if (process.platform === "darwin")
    return join(homedir(), "Library", "Caches", "agent-hub-release");
  if (process.platform === "win32") {
    return join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "agent-hub-release");
  }
  return join(env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "agent-hub-release");
}

async function download(url, to, sha256, fetchImpl) {
  const response = await fetchImpl(url);
  if (!response.ok || response.body === null) throw new Error(`${url}: HTTP ${response.status}`);
  const hash = createHash("sha256");
  const part = `${to}.part`;
  await pipeline(
    Readable.fromWeb(response.body),
    async function* (source) {
      for await (const chunk of source) {
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(part),
  );
  const got = hash.digest("hex");
  if (got !== sha256) {
    rmSync(part, { force: true });
    throw new Error(`${url}: SHA-256 ${got} is not the pinned ${sha256}`);
  }
  renameSync(part, to);
}

/**
 * The binary and the LICENSE of one platform's Node: `{binary, license, version}` (files in the
 * cache). Hash checks happen on every use, not only after the download.
 */
export async function fetchNode(
  platform,
  { pin = readNodePin(), cache = cacheDir(), fetchImpl = fetch } = {},
) {
  const entry = pin.platforms[platform];
  if (!entry) throw new Error(`node.json has no ${platform}`);
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, entry.file);
  if (!existsSync(archive) || (await sha256File(archive)) !== entry.sha256) {
    log(`downloading ${entry.file}`);
    await download(
      `https://nodejs.org/dist/v${pin.version}/${entry.file}`,
      archive,
      entry.sha256,
      fetchImpl,
    );
  }
  const dir = join(cache, `${entry.file}.extracted-${entry.sha256.slice(0, 12)}`);
  const exe = platform.startsWith("win32") ? "node.exe" : "node";
  const binary = join(dir, exe);
  const license = join(dir, "LICENSE");
  if (!existsSync(binary) || !existsSync(license)) {
    const tmp = `${dir}.tmp`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    const top = entry.file.replace(/\.(tar\.gz|zip)$/, "");
    if (entry.file.endsWith(".zip")) {
      const zip = readZip(readFileSync(archive));
      for (const name of [exe, "LICENSE"]) {
        const member = zip.get(`${top}/${name}`);
        if (!member) throw new Error(`${entry.file}: no ${name}`);
        writeFileSync(join(tmp, name), member.data());
      }
    } else {
      run("tar", [
        "-xzf",
        archive,
        "-C",
        tmp,
        "--strip-components=1",
        `${top}/bin/node`,
        `${top}/LICENSE`,
      ]);
      renameSync(join(tmp, "bin", "node"), join(tmp, "node"));
      rmSync(join(tmp, "bin"), { recursive: true, force: true });
    }
    chmodSync(join(tmp, exe), 0o755);
    if (process.platform === "darwin" && platform.startsWith("darwin")) {
      run("codesign", ["--verify", join(tmp, exe)]);
    }
    rmSync(dir, { recursive: true, force: true });
    renameSync(tmp, dir);
  }
  return { binary, license, version: pin.version };
}
