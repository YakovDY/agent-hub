import { createHash } from "node:crypto";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { loadSigningKey, makeKeys, signBytes } from "../lib/keys.mjs";
import { manifestText } from "../lib/manifest-text.mjs";
import { publish, REQUIRED_PLATFORMS } from "../publish.mjs";
import { tmp } from "./support/fake-repo.mjs";

const COMMIT = "c".repeat(40);
const dirs = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
afterEach(() => vi.unstubAllEnvs());

const base = tmp();
dirs.push(base);
const keysFile = join(base, "release-keys.ts");
writeFileSync(
  keysFile,
  "// release-keys:begin\nexport const RELEASE_PUBLIC_KEYS: readonly string[] = [];\n// release-keys:end\n",
);
const home = join(base, "keys");
const keys = makeKeys({ home, keysFile });
const signKey = loadSigningKey(home);

/** A signed release folder; `platforms` and `version` can be changed. */
function release({ platforms = REQUIRED_PLATFORMS, version = "1.0.0", sign = true } = {}) {
  const out = tmp("rel-pub-");
  dirs.push(out);
  const files = platforms.map((platform) => {
    const name = `agent-hub-${version}-${platform}.${platform.startsWith("win32") ? "zip" : "tar.gz"}`;
    const data = `data ${platform}`;
    writeFileSync(join(out, name), data);
    return {
      platform,
      name,
      size: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    };
  });
  const bytes = Buffer.from(
    manifestText({
      schema: 1,
      version,
      commit: COMMIT,
      createdAt: "2026-12-01T00:00:00.000Z",
      settings: "a".repeat(64),
      files,
    }),
  );
  writeFileSync(join(out, "manifest.json"), bytes);
  if (sign) writeFileSync(join(out, "manifest.sig"), `${signBytes(bytes, signKey)}\n`);
  writeFileSync(join(out, "install.sh"), "#!/bin/sh");
  return out;
}

/** A `gh` that logs its arguments. `tagSha` is what the tag lookup answers. */
function fakeGh({ signedIn = true, exists = false, tagSha = "" } = {}) {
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
if [ "$1" = api ]; then echo "${tagSha}"; exit 0; fi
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
const creates = (calls) => calls().filter((c) => c.startsWith("release create"));

describe.skipIf(process.platform === "win32")("release:publish", () => {
  it("says what to do without gh", async () => {
    const out = release();
    const empty = tmp();
    dirs.push(empty);
    vi.stubEnv("PATH", empty);
    const say = quiet();
    expect(await publish({ out, yes: true, keys })).toBe(1);
    expect(say.mock.calls.flat().join("\n")).toMatch(/gh. is not installed/);
  });
  it("does nothing without --yes, and asks for a sign-in", async () => {
    const calls = fakeGh();
    quiet();
    expect(await publish({ out: release(), keys })).toBe(2);
    expect(creates(calls)).toEqual([]);
    fakeGh({ signedIn: false });
    const say = quiet();
    expect(await publish({ out: release(), yes: true, keys })).toBe(1);
    expect(say.mock.calls.flat().join("\n")).toMatch(/gh auth login/);
  });
  it("creates the release with the assets, the commit and the installer", async () => {
    const calls = fakeGh();
    quiet();
    expect(await publish({ out: release(), yes: true, keys })).toBe(0);
    const [create] = creates(calls);
    for (const part of [
      "v1.0.0",
      "manifest.json",
      "manifest.sig",
      "install.sh",
      `--target ${COMMIT}`,
      "linux-x64.tar.gz",
    ]) {
      expect(create).toContain(part);
    }
    expect(create).not.toContain("--prerelease");
  });
  it("marks a prerelease version", async () => {
    const calls = fakeGh();
    quiet();
    expect(await publish({ out: release({ version: "1.0.0-rc.1" }), yes: true, keys })).toBe(0);
    expect(creates(calls)[0]).toContain("--prerelease");
  });
  it("verifies first: wrong key, changed manifest, missing signature, changed archive, missing platform", async () => {
    const calls = fakeGh();
    const say = quiet();
    expect(await publish({ out: release(), yes: true, keys: [keys[1]] })).toBe(1);
    const changed = release();
    writeFileSync(
      join(changed, "manifest.json"),
      `${readFileSync(join(changed, "manifest.json"), "utf8")} `,
    );
    expect(await publish({ out: changed, yes: true, keys })).toBe(1);
    expect(await publish({ out: release({ sign: false }), yes: true, keys })).toBe(1);
    const tampered = release();
    writeFileSync(join(tampered, "agent-hub-1.0.0-linux-x64.tar.gz"), "longer data!!");
    expect(await publish({ out: tampered, yes: true, keys })).toBe(1);
    expect(await publish({ out: release({ platforms: ["linux-x64"] }), yes: true, keys })).toBe(1);
    expect(say.mock.calls.flat().join("\n")).toMatch(/no file for darwin-arm64/);
    expect(creates(calls)).toEqual([]);
  });
  it("requires all four platforms, linux-arm64 included", async () => {
    expect(REQUIRED_PLATFORMS).toContain("linux-arm64");
    const say = quiet();
    fakeGh();
    const three = REQUIRED_PLATFORMS.filter((p) => p !== "linux-arm64");
    expect(await publish({ out: release({ platforms: three }), yes: true, keys })).toBe(1);
    expect(say.mock.calls.flat().join("\n")).toMatch(/no file for linux-arm64/);
  });
  it("leaves an existing release or a tag on another commit alone", async () => {
    quiet();
    let calls = fakeGh({ exists: true });
    expect(await publish({ out: release(), yes: true, keys })).toBe(1);
    expect(creates(calls)).toEqual([]);
    calls = fakeGh({ tagSha: "d".repeat(40) });
    expect(await publish({ out: release(), yes: true, keys })).toBe(1);
    expect(creates(calls)).toEqual([]);
    calls = fakeGh({ tagSha: COMMIT });
    expect(await publish({ out: release(), yes: true, keys })).toBe(0);
  });
});
