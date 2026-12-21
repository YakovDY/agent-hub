/** Archives of one staged version: `.tar.gz` through the system `tar`, `.zip` through our writer. */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { walk } from "./util.mjs";
import { zipChunks } from "./zip.mjs";

function tarFlavour() {
  const r = spawnSync("tar", ["--version"], { encoding: "utf8" });
  if (r.error || r.status !== 0) throw new Error("`tar` is not available");
  return /GNU tar/.test(r.stdout) ? "gnu" : "bsd";
}

/**
 * `<out>` holds `<version>/` as the one top folder. Entries are sorted, owners are 0, times come
 * from the files (the stage sets them to the commit time), the gzip header has no time.
 */
export async function makeTarGz(stageRoot, version, outFile) {
  const entries = walk(join(stageRoot, version));
  // Modes must not depend on the umask of the machine that builds.
  chmodSync(join(stageRoot, version), 0o755);
  for (const { abs, stat } of entries) {
    chmodSync(abs, stat.isDirectory() || stat.mode & 0o100 ? 0o755 : 0o644);
  }
  const names = [version, ...entries.map((i) => `${version}/${i.rel}`)];
  const tmp = mkdtempSync(join(tmpdir(), "rel-tar-"));
  try {
    const list = join(tmp, "list.txt");
    writeFileSync(list, `${names.join("\n")}\n`);
    const plain = join(tmp, "bundle.tar");
    const common = ["-cf", plain, "-C", stageRoot, "--no-recursion", "-T", list];
    const args =
      tarFlavour() === "gnu"
        ? ["--format=gnu", "--owner=0", "--group=0", "--numeric-owner", ...common]
        : [
            "--format",
            "gnutar",
            "--uid",
            "0",
            "--gid",
            "0",
            "--uname",
            "",
            "--gname",
            "",
            "--no-xattrs",
            ...common,
          ];
    const r = spawnSync("tar", args, {
      encoding: "utf8",
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    if (r.status !== 0) throw new Error(`tar failed: ${r.stderr}`);
    await pipeline(createReadStream(plain), createGzip({ level: 9 }), createWriteStream(outFile));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function makeZip(stageRoot, version, outFile, mtimeMs) {
  const entries = walk(join(stageRoot, version))
    .filter((i) => i.stat.isFile())
    .map((i) => ({
      name: `${version}/${i.rel}`,
      data: readFileSync(i.abs),
      mode: i.stat.mode & 0o100 ? 0o755 : 0o644,
    }));
  writeFileSync(outFile, Buffer.concat(zipChunks(entries, mtimeMs)));
}
