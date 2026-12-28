import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Layout } from "@agent-hub/platform/layout";
import type { ServiceKind } from "@agent-hub/platform/service";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import { ConcurrentEditError, editAtomically } from "../src/install/atomic.ts";
import { defaultInstallContext, installPaths } from "../src/install/context.ts";
import { buildPlist } from "../src/install/plist.ts";
import { placeRuntimeNode, refreshRuntimeNode } from "../src/install/runtime-node.ts";
import { serviceSpec } from "../src/install/service.ts";

const mac = posixOnly("LaunchAgent plist");
const posix = posixOnly("POSIX mode bits and symlinks");

describe("atomic settings edit", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ahs-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  posix.it("keeps the mode, creates a missing file 0600, and edits a symlink at its target", () => {
    const file = join(dir, "s.json");
    writeFileSync(file, "{}\n", { mode: 0o640 });
    chmodSync(file, 0o640);
    editAtomically(file, () => ({ write: Buffer.from("[1]\n") }));
    expect(readFileSync(file, "utf8")).toBe("[1]\n");
    expect(statSync(file).mode & 0o777).toBe(0o640);

    const fresh = join(dir, "new.json");
    editAtomically(fresh, (before) => {
      expect(before.bytes).toBeNull();
      return { write: Buffer.from("{}\n") };
    });
    expect(statSync(fresh).mode & 0o777).toBe(0o600);

    const link = join(dir, "link.json");
    symlinkSync("s.json", link);
    editAtomically(link, () => ({ write: Buffer.from("[2]\n") }));
    expect(readFileSync(file, "utf8")).toBe("[2]\n");
    expect(readFileSync(link, "utf8")).toBe("[2]\n");
  });

  it("redoes the edit when the file changed before the rename, and gives up after 3", () => {
    const file = join(dir, "s.json");
    writeFileSync(file, "a\n");
    let calls = 0;
    const outcome = editAtomically(
      file,
      (before) => {
        calls += 1;
        return { write: Buffer.concat([before.bytes ?? Buffer.alloc(0), Buffer.from("ours\n")]) };
      },
      {
        beforeCommit: (attempt) => {
          if (attempt === 1) writeFileSync(file, "a\nforeign\n");
        },
      },
    );
    expect(calls).toBe(2);
    expect(outcome.before.bytes?.toString()).toBe("a\nforeign\n");
    expect(readFileSync(file, "utf8")).toBe("a\nforeign\nours\n");

    let n = 0;
    expect(() =>
      editAtomically(file, () => ({ write: Buffer.from("never\n") }), {
        beforeCommit: () => writeFileSync(file, `other ${++n}\n`),
      }),
    ).toThrow(ConcurrentEditError);
    expect(readFileSync(file, "utf8")).toBe("other 3\n");
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

mac.describe("LaunchAgent plist", () => {
  it("escapes values and adds the port offset only when non-zero", () => {
    const input = {
      nodePath: "/opt/node/bin/node",
      coreMain: "/r/a&b/packages/core/dist/main.js",
      stateDir: "/Users/u/.agent-hub",
      pathBin: "/Users/u/.local/bin/claude",
      portOffset: 0,
      outLog: "/Users/u/.agent-hub/logs/launchd.out.log",
      errLog: "/Users/u/.agent-hub/logs/launchd.err.log",
    };
    const plain = buildPlist(input);
    expect(plain).toContain("<string>/r/a&amp;b/packages/core/dist/main.js</string>");
    expect(plain).toContain("<string>/Users/u/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>");
    expect(plain).not.toContain("AGENT_HUB_PORT_OFFSET");
    expect(buildPlist({ ...input, portOffset: 1600 })).toContain(
      "<key>AGENT_HUB_PORT_OFFSET</key>\n\t\t<string>1600</string>",
    );
    expect(buildPlist(input)).toBe(plain);
  });
});

describe("FB-118: the service's own copy of node", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ahr-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const bundle = (): Extract<Layout, { kind: "bundle" }> => ({
    kind: "bundle",
    root: join(dir, "versions", "2.0.0"),
    packagesDir: join(dir, "versions", "2.0.0", "node_modules", "@agent-hub"),
    version: "2.0.0",
    installRoot: dir,
    current: join(dir, "current"),
    stablePackagesDir: join(dir, "current", "node_modules", "@agent-hub"),
    stableNode: join(dir, "current", "node", "bin", "node"),
    runtimeNode: join(dir, "runtime", "agent-hub"),
  });

  it("is what a bundle's LaunchAgent runs; other services and a checkout keep their node", () => {
    const checkout = { ...defaultInstallContext(), env: { HOME: dir } };
    const bundled = {
      ...checkout,
      layout: bundle(),
      nodePath: bundle().stableNode,
    };
    const node = (ctx: typeof checkout, kind: ServiceKind) =>
      serviceSpec(ctx, installPaths(ctx), null, null, kind).nodePath;
    expect(node(bundled, "launchd")).toBe(bundle().runtimeNode);
    expect(node(bundled, "systemd")).toBe(bundle().stableNode);
    expect(node(bundled, "windows-task")).toBe(bundle().stableNode);
    expect(node(bundled, "wsl-task")).toBe(bundle().stableNode);
    expect(node(checkout, "launchd")).toBe(checkout.nodePath);
  });

  posix.it("copies a real file, keeps an equal one and replaces a different one", () => {
    const real = join(dir, "node-real");
    writeFileSync(real, "node 1");
    const source = join(dir, "node-link");
    symlinkSync(real, source);
    const dest = join(dir, "runtime", "agent-hub");

    expect(placeRuntimeNode(source, dest)).toBe("copied");
    const first = lstatSync(dest);
    expect(first.isFile()).toBe(true);
    expect(first.mode & 0o777).toBe(0o755);
    expect(first.ino).not.toBe(lstatSync(real).ino);
    expect(readFileSync(dest, "utf8")).toBe("node 1");

    chmodSync(dest, 0o644);
    expect(placeRuntimeNode(source, dest)).toBe("kept");
    expect(lstatSync(dest).ino).toBe(first.ino);
    expect(lstatSync(dest).mode & 0o777).toBe(0o755);

    writeFileSync(real, "node 2");
    expect(placeRuntimeNode(source, dest)).toBe("copied");
    expect(lstatSync(dest).ino).not.toBe(first.ino);
    expect(readFileSync(dest, "utf8")).toBe("node 2");
    expect(readdirSync(join(dir, "runtime"))).toEqual(["agent-hub"]);
  });

  it("leaves no temp file when the copy fails", () => {
    const dest = join(dir, "runtime", "agent-hub");
    mkdirSync(join(dir, "runtime"));
    expect(() => placeRuntimeNode(join(dir, "no-node"), dest)).toThrow();
    expect(readdirSync(join(dir, "runtime"))).toEqual([]);
  });

  posix.it("follows the version an update switched to, only where a copy already exists", () => {
    const version = join(dir, "versions", "2.1.0", "node", "bin");
    mkdirSync(version, { recursive: true });
    writeFileSync(join(version, "node"), "node of 2.1.0");
    refreshRuntimeNode(bundle(), "2.1.0");
    expect(existsSync(join(dir, "runtime"))).toBe(false);
    mkdirSync(join(dir, "runtime"));
    writeFileSync(bundle().runtimeNode, "older");
    refreshRuntimeNode(bundle(), "2.1.0");
    expect(readFileSync(bundle().runtimeNode, "utf8")).toBe("node of 2.1.0");
  });
});
