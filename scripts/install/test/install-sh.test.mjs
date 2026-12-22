import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { manifestText } from "../../release/lib/manifest-text.mjs";
import { tmp } from "../../release/test/support/fake-repo.mjs";

const SCRIPT = fileURLToPath(new URL("../install.sh", import.meta.url));
const dirs = [];
const track = (d) => {
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const NODE_STUB = `#!/bin/sh
if [ "$1" = --version ]; then
  if [ -n "$FAKE_NO_LIBATOMIC" ]; then
    echo "node: error while loading shared libraries: libatomic.so.1: cannot open shared object file" >&2
    exit 127
  fi
  echo v26.0.0
  exit 0
fi
echo "$@" > "$AGENT_HUB_TEST_RECORD"
`;

function put(path, text, mode = 0o644) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
}

/** A release folder with a tiny bundle for linux-x64 (the stubbed `uname` says Linux x86_64). */
function release({ version = "1.0.0", hash, size, cut = false, platform = "linux-x64" } = {}) {
  const dir = track(tmp("inst-rel-"));
  const src = track(tmp("inst-src-"));
  put(join(src, version, "bundle.json"), `{"schema": 1, "version": "${version}"}\n`);
  put(join(src, version, "node/bin/node"), NODE_STUB, 0o755);
  put(join(src, version, "node_modules/@agent-hub/cli/bin/agent-hub.mjs"), "// cli");
  const name = `agent-hub-${version}-${platform}.tar.gz`;
  spawnSync("tar", ["-czf", join(dir, name), "-C", src, version]);
  const bytes = readFileSync(join(dir, name));
  const entry = {
    platform,
    name,
    size: size ?? bytes.length,
    sha256: hash ?? createHash("sha256").update(bytes).digest("hex"),
  };
  writeFileSync(
    join(dir, "manifest.json"),
    manifestText({
      schema: 1,
      version,
      commit: "a".repeat(40),
      createdAt: "2026-12-01T00:00:00.000Z",
      settings: "b".repeat(64),
      files: [entry],
    }),
  );
  if (cut) writeFileSync(join(dir, name), bytes.subarray(0, bytes.length - 20));
  return dir;
}

/** A fake `uname`, and nothing else new on the PATH. */
function stubs(sys = "Linux", cpu = "x86_64") {
  const bin = track(tmp("inst-bin-"));
  put(
    join(bin, "uname"),
    `#!/bin/sh\ncase "$1" in -s) echo ${sys};; -m) echo ${cpu};; *) echo ${sys};; esac\n`,
    0o755,
  );
  return bin;
}

function install(args, { bin = stubs(), env = {}, home } = {}) {
  home ??= track(tmp("inst-home-"));
  const record = join(home, "record.txt");
  return new Promise((done) => {
    // detached: no controlling terminal, as in `curl | sh` under cron or CI
    const child = spawn("sh", [SCRIPT, ...args], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: home,
        AGENT_HUB_TEST_RECORD: record,
        AGENT_HUB_OS_RELEASE: "/nonexistent",
        ...env,
      },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) =>
      done({
        code,
        out,
        home,
        root: join(home, ".local/share/agent-hub"),
        record: existsSync(record) ? readFileSync(record, "utf8").trim() : null,
      }),
    );
  });
}

describe("install.sh", () => {
  it("passes sh -n", () => {
    expect(spawnSync("sh", ["-n", SCRIPT]).status).toBe(0);
  });
  const hasShellcheck = spawnSync("shellcheck", ["--version"]).status === 0;
  it.skipIf(!hasShellcheck)("passes shellcheck", () => {
    expect(spawnSync("shellcheck", ["-s", "sh", SCRIPT], { encoding: "utf8" }).stdout).toBe("");
  });

  it("installs from --from and runs setup with the version's own node and the passed flags", async () => {
    const r = await install(["--from", release(), "--yes", "--no-open"]);
    expect(r.out).toContain("agent-hub 1.0.0 for linux-x64");
    expect(r.code).toBe(0);
    const cli = join(r.root, "versions/1.0.0/node_modules/@agent-hub/cli/bin/agent-hub.mjs");
    expect(r.record).toBe(`${cli} setup --yes --no-open`);
    expect(readdirSync(join(r.root, "versions"))).toEqual(["1.0.0"]);
  });

  it("copies the SDK's file from the release folder into npm/, and no other package", async () => {
    const dir = release();
    writeFileSync(join(dir, "claude-agent-sdk-0.3.333.tgz"), "x");
    writeFileSync(join(dir, "claude-agent-sdk-linux-x64-0.3.333.tgz"), "x");
    const r = await install(["--from", dir, "--yes"]);
    expect(r.code).toBe(0);
    expect(readdirSync(join(r.root, "npm"))).toEqual(["claude-agent-sdk-0.3.333.tgz"]);
  });

  it("downloads from a server, and a second run reuses the version without fetching the archive", async () => {
    const dir = release();
    const hits = [];
    const server = createServer((req, res) => {
      hits.push(req.url);
      try {
        const body = readFileSync(join(dir, req.url));
        res.writeHead(200).end(body);
      } catch {
        res.writeHead(404).end();
      }
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const env = { AGENT_HUB_RELEASE_URL: `http://127.0.0.1:${server.address().port}` };
    try {
      const home = track(tmp("inst-home-"));
      const first = await install(["--yes"], { env, home });
      expect(first.code).toBe(0);
      expect(hits).toEqual(["/manifest.json", "/agent-hub-1.0.0-linux-x64.tar.gz"]);
      hits.length = 0;
      const second = await install(["--yes"], { env, home });
      expect(second.code).toBe(0);
      expect(second.out).toContain("already unpacked");
      expect(hits).toEqual(["/manifest.json"]);
    } finally {
      server.close();
    }
  });

  it("says there is no public release on a 404, and leaves nothing behind", async () => {
    const server = createServer((_req, res) => res.writeHead(404).end());
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
      const r = await install(["--yes"], {
        env: { AGENT_HUB_RELEASE_URL: `http://127.0.0.1:${server.address().port}` },
      });
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/no public release found/);
      expect(r.out).toContain("--from");
      expect(existsSync(r.root)).toBe(false);
    } finally {
      server.close();
    }
  });

  it.each([
    ["a wrong hash", { hash: "0".repeat(64) }, /SHA-256/],
    ["a wrong size", { size: 12345 }, /bytes/],
    ["a cut archive", { cut: true }, /bytes/],
  ])("refuses %s and leaves nothing behind", async (_n, options, message) => {
    const r = await install(["--from", release(options), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(message);
    expect(existsSync(r.root)).toBe(false);
    expect(r.record).toBeNull();
  });

  it("picks linux-arm64 on an aarch64 Linux", async () => {
    const r = await install(["--from", release({ platform: "linux-arm64" }), "--yes"], {
      bin: stubs("Linux", "aarch64"),
    });
    expect(r.out).toContain("agent-hub 1.0.0 for linux-arm64");
    expect(r.code).toBe(0);
  });

  it("refuses an unsupported platform and names the supported ones", async () => {
    const r = await install(["--from", release(), "--yes"], { bin: stubs("Darwin", "x86_64") });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not supported.*Apple silicon.*Linux x64.*install\.ps1/);
  });

  it("asks for a terminal when there is none and no --yes", async () => {
    const r = await install(["--from", release()]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no terminal.*--yes/);
    expect(r.record).toBeNull();
  });

  it("names the libatomic command for the distribution and stops", async () => {
    const osRelease = join(track(tmp()), "os-release");
    writeFileSync(osRelease, "ID=ubuntu\nID_LIKE=debian\n");
    const r = await install(["--from", release(), "--yes"], {
      env: { FAKE_NO_LIBATOMIC: "1", AGENT_HUB_OS_RELEASE: osRelease },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain("sudo apt-get install -y libatomic1");
    expect(existsSync(r.root)).toBe(false);
  });

  it("replaces an incomplete version folder that is not current", async () => {
    const home = track(tmp("inst-home-"));
    const half = join(home, ".local/share/agent-hub/versions/1.0.0");
    put(join(half, "junk"), "x");
    const r = await install(["--from", release(), "--yes"], { home });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Replacing the incomplete");
    expect(existsSync(join(half, "junk"))).toBe(false);
  });

  it("sees a process that runs from the folder by a fixed string, not a pattern", async () => {
    const home = track(tmp("inst-home-"));
    const half = join(home, ".local/share/agent-hub/versions/1.0.0");
    put(join(half, "junk"), "x");
    // A process whose command line holds the folder; the dots in the version are plain dots.
    const holder = spawn("sh", ["-c", "sleep 30; :", `${half}/node`], { stdio: "ignore" });
    try {
      const r = await install(["--from", release(), "--yes"], { home });
      expect(r.code).toBe(1);
      expect(r.out).toContain("something runs from");
      expect(existsSync(join(half, "junk"))).toBe(true);
    } finally {
      holder.kill();
    }
    // A look-alike folder (the dots as a regex would match) does not stop the replacement.
    const other = track(tmp("inst-home-"));
    const alike = join(other, ".local/share/agent-hub/versions/1.0.0");
    put(join(alike, "junk"), "x");
    const decoy = spawn(
      "sh",
      ["-c", "sleep 30; :", join(other, ".local/share/agent-hub/versions/1x0x0/node")],
      {
        stdio: "ignore",
      },
    );
    try {
      const r = await install(["--from", release(), "--yes"], { home: other });
      expect(r.code, r.out).toBe(0);
    } finally {
      decoy.kill();
    }
  });

  it("will not replace an incomplete version that current points at", async () => {
    const home = track(tmp("inst-home-"));
    const root = join(home, ".local/share/agent-hub");
    put(join(root, "versions/1.0.0/junk"), "x");
    spawnSync("ln", ["-s", "versions/1.0.0", join(root, "current")]);
    const r = await install(["--from", release(), "--yes"], { home });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/current version/);
    expect(existsSync(join(root, "versions/1.0.0/junk"))).toBe(true);
  });

  it("--help prints the options without installing", async () => {
    const r = await install(["--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--from");
    expect(existsSync(r.root)).toBe(false);
  });
});
