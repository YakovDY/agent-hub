import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { publish } from "../publish.mjs";
import { tmp } from "./support/fake-repo.mjs";

const dirs = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
afterEach(() => vi.unstubAllEnvs());

function release() {
  const out = tmp("rel-pub-");
  dirs.push(out);
  const file = {
    platform: "linux-x64",
    name: "agent-hub-1.0.0-linux-x64.tar.gz",
    size: 4,
    sha256: "a".repeat(64),
  };
  writeFileSync(join(out, file.name), "data");
  writeFileSync(
    join(out, "manifest.json"),
    JSON.stringify({ version: "1.0.0", commit: "c".repeat(40), files: [file] }),
  );
  writeFileSync(join(out, "manifest.sig"), "sig");
  writeFileSync(join(out, "install.sh"), "#!/bin/sh");
  return out;
}

/** A `gh` that logs its arguments; `release view` fails unless `exists`. */
function fakeGh({ signedIn = true, exists = false } = {}) {
  const bin = tmp("rel-gh-");
  dirs.push(bin);
  const log = join(bin, "calls.log");
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
echo "$@" >> "${log}"
case "$1 $2" in
  "auth status") exit ${signedIn ? 0 : 1};;
  "release view") exit ${exists ? 0 : 1};;
esac
echo "https://example.invalid/release"
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
  return () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n");
    } catch {
      return [];
    }
  };
}

const quiet = () => vi.spyOn(console, "log").mockImplementation(() => {});

describe.skipIf(process.platform === "win32")("release:publish", () => {
  it("says what to do without gh", () => {
    const out = release();
    const empty = tmp();
    dirs.push(empty);
    vi.stubEnv("PATH", empty);
    const say = quiet();
    expect(publish({ out, yes: true })).toBe(1);
    expect(say.mock.calls.flat().join("\n")).toMatch(/gh. is not installed/);
  });
  it("does nothing without --yes", () => {
    const calls = fakeGh();
    quiet();
    expect(publish({ out: release() })).toBe(2);
    expect(calls().some((c) => c.startsWith("release create"))).toBe(false);
  });
  it("asks for a sign-in", () => {
    fakeGh({ signedIn: false });
    const say = quiet();
    expect(publish({ out: release(), yes: true })).toBe(1);
    expect(say.mock.calls.flat().join("\n")).toMatch(/gh auth login/);
  });
  it("creates the release with the assets, the commit and the installer", () => {
    const calls = fakeGh();
    quiet();
    const out = release();
    expect(publish({ out, yes: true })).toBe(0);
    const create = calls().find((c) => c.startsWith("release create"));
    expect(create).toContain("v1.0.0");
    expect(create).toContain("agent-hub-1.0.0-linux-x64.tar.gz");
    expect(create).toContain("manifest.json");
    expect(create).toContain("manifest.sig");
    expect(create).toContain("install.sh");
    expect(create).toContain(`--target ${"c".repeat(40)}`);
  });
  it("leaves an existing release alone and refuses a changed archive", () => {
    const calls = fakeGh({ exists: true });
    quiet();
    const out = release();
    expect(publish({ out, yes: true })).toBe(1);
    expect(calls().some((c) => c.startsWith("release create"))).toBe(false);
    writeFileSync(join(out, "agent-hub-1.0.0-linux-x64.tar.gz"), "longer data");
    expect(publish({ out, yes: true })).toBe(1);
    mkdirSync(join(out, "x"));
  });
});
