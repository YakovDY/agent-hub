#!/usr/bin/env node
// Manual: node scripts/install/test/install-ps1.container.mjs
// Runs install.ps1 under PowerShell 7 on Linux in a container (mcr.microsoft.com/powershell). Only
// what works off Windows: help, platform refusal, manifest, size and hash checks, nothing left
// behind (the 404 message is not covered here). Unpacking and setup need Windows paths; they are checked on the real PC.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { manifestText } from "../../release/lib/manifest-text.mjs";
import { zipChunks } from "../../release/lib/zip.mjs";

const SCRIPT_DIR = fileURLToPath(new URL("..", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "ps1-test-"));

function release(name, { hash, size, cut }) {
  const dir = join(work, name);
  mkdirSync(dir);
  const zip = Buffer.concat(
    zipChunks([{ name: "1.0.0/bundle.json", data: Buffer.from("{}"), mode: 0o644 }], 0),
  );
  const file = "agent-hub-1.0.0-win32-x64.zip";
  writeFileSync(join(dir, file), cut ? zip.subarray(0, zip.length - 5) : zip);
  const entry = {
    platform: "win32-x64",
    name: file,
    size: size ?? zip.length,
    sha256: hash ?? createHash("sha256").update(zip).digest("hex"),
  };
  writeFileSync(
    join(dir, "manifest.json"),
    manifestText({
      schema: 1,
      version: "1.0.0",
      commit: "a".repeat(40),
      createdAt: "2026-12-01T00:00:00.000Z",
      settings: "b".repeat(64),
      files: [entry],
    }),
  );
  return dir;
}

function pwsh(args, { env = {}, mounts = [] } = {}) {
  const r = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--platform",
      "linux/amd64",
      "-v",
      `${SCRIPT_DIR}:/s:ro`,
      ...mounts.flatMap((m) => ["-v", m]),
      ...Object.entries({ HOME: "/tmp/h", ...env }).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      "mcr.microsoft.com/powershell:latest",
      "pwsh",
      "-NoProfile",
      "-NonInteractive",
      "-File",
      "/s/install.ps1",
      ...args,
    ],
    { encoding: "utf8" },
  );
  return { out: r.stdout + r.stderr, code: r.status };
}

let failed = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) {
    failed++;
    console.log(detail);
  }
};
const T = { AGENT_HUB_TEST_PLATFORM: "win32-x64" };

try {
  const good = release("good", {});
  let r = pwsh(["-Help"]);
  check("-Help", /Usage: install\.ps1/.test(r.out), r.out);
  r = pwsh(["-From", "/rel", "-Yes"], { mounts: [`${good}:/rel:ro`] });
  check("refuses a system that is not Windows", /not Windows/.test(r.out), r.out);
  for (const [name, options, re] of [
    ["wrong hash", { hash: "0".repeat(64) }, /SHA-256/],
    ["wrong size", { size: 99999 }, /bytes/],
    ["cut archive", { cut: true }, /bytes/],
  ]) {
    const dir = release(name.replace(" ", "-"), options);
    r = pwsh(["-From", "/rel", "-Yes"], { env: T, mounts: [`${dir}:/rel:ro`] });
    check(name, re.test(r.out) && /nothing was installed/.test(r.out) && r.code === 1, r.out);
  }
  r = pwsh(["-From", "/rel", "-Yes"], {
    env: { ...T, AGENT_HUB_INSTALL_ROOT: "/tmp/root" },
    mounts: [`${good}:/rel:ro`],
  });
  check(
    "parses the manifest and reaches the unpack step",
    /agent-hub 1\.0\.0 for win32-x64/.test(r.out),
    r.out,
  );
  r = pwsh(["-From", "/rel", "-Yes", "-Version", "9.9.9"], { env: T, mounts: [`${good}:/rel:ro`] });
  check(
    "asked version differs from the manifest (and -File exits with 1)",
    /asked for 9\.9\.9/.test(r.out) && r.code === 1,
    r.out,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
