import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  detectLayout,
  installRoot,
  type LinkFs,
  listVersions,
  readCurrent,
  recordedPaths,
  removeCurrent,
  stablePath,
  switchCurrent,
} from "./layout.ts";

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "ahl-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function version(
  root: string,
  name: string,
  bundle: unknown = { schema: 1, version: name },
): string {
  const folder = join(root, "versions", name);
  mkdirSync(join(folder, "node_modules", "@agent-hub", "core", "dist"), { recursive: true });
  writeFileSync(join(folder, "bundle.json"), JSON.stringify(bundle));
  writeFileSync(join(folder, "node_modules", "@agent-hub", "core", "dist", "main.js"), "");
  return join(folder, "node_modules", "@agent-hub", "core", "dist", "main.js");
}

describe("detectLayout", () => {
  it("sees a checkout from a module of packages/<name>", () => {
    const file = join(dir, "repo", "packages", "core", "src", "x.ts");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "");
    expect(detectLayout(file)).toEqual({
      kind: "checkout",
      root: join(dir, "repo"),
      packagesDir: join(dir, "repo", "packages"),
      version: null,
    });
  });

  it("sees a bundle by its bundle.json and gives the stable paths through current", () => {
    const file = version(dir, "1.2.3");
    const layout = detectLayout(file);
    expect(layout).toEqual({
      kind: "bundle",
      root: join(dir, "versions", "1.2.3"),
      packagesDir: join(dir, "versions", "1.2.3", "node_modules", "@agent-hub"),
      version: "1.2.3",
      installRoot: dir,
      current: join(dir, "current"),
      stablePackagesDir: join(dir, "current", "node_modules", "@agent-hub"),
      stableNode: join(dir, "current", "node", "bin", "node"),
      runtimeNode: join(dir, "runtime", "agent-hub"),
    });
    expect(recordedPaths(layout, "/run/node")).toEqual({
      repoRoot: join(dir, "current"),
      packagesDir: join(dir, "current", "node_modules", "@agent-hub"),
      nodePath: join(dir, "current", "node", "bin", "node"),
    });
    expect(stablePath(layout, join(layout.root, "node_modules", "x", "y.js"))).toBe(
      join(dir, "current", "node_modules", "x", "y.js"),
    );
    expect(stablePath(layout, "/elsewhere/y.js")).toBe("/elsewhere/y.js");
  });

  it("does not take a bundle.json that is invalid or names another version", () => {
    for (const bad of [
      { schema: 2, version: "1.0.0" },
      { schema: 1, version: "2.0.0" },
      "x",
      { schema: 1 },
    ]) {
      rmSync(join(dir, "versions"), { recursive: true, force: true });
      expect(detectLayout(version(dir, "1.0.0", bad)).kind).toBe("checkout");
    }
  });

  it("follows a link into the real version folder", () => {
    const file = version(dir, "1.2.3");
    switchCurrent(dir, "1.2.3");
    expect(
      detectLayout(file.replace(join(dir, "versions", "1.2.3"), join(dir, "current"))).kind,
    ).toBe("bundle");
  });
});

describe("installRoot", () => {
  it("is per OS, and AGENT_HUB_INSTALL_ROOT moves it (absolute only)", () => {
    const home = () => "/home/u";
    expect(installRoot({ platform: "darwin", env: { HOME: "/Users/u" }, homedir: home })).toBe(
      "/Users/u/.local/share/agent-hub",
    );
    expect(installRoot({ platform: "linux", env: {}, homedir: home })).toBe(
      "/home/u/.local/share/agent-hub",
    );
    expect(
      installRoot({ platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" } }),
    ).toBe("C:\\Users\\u\\AppData\\Local\\agent-hub");
    expect(
      installRoot({ platform: "win32", env: { USERPROFILE: "C:\\Users\\u" }, homedir: home }),
    ).toBe("C:\\Users\\u\\AppData\\Local\\agent-hub");
    expect(installRoot({ platform: "linux", env: { AGENT_HUB_INSTALL_ROOT: "/tmp/x/" } })).toBe(
      "/tmp/x",
    );
    expect(() =>
      installRoot({ platform: "linux", env: { AGENT_HUB_INSTALL_ROOT: "rel/x" } }),
    ).toThrow("absolute");
  });
});

describe("current and the versions", () => {
  it("switches in one step, reads what current points to and lists versions", () => {
    version(dir, "1.0.0");
    version(dir, "1.10.0");
    version(dir, "1.2.0");
    mkdirSync(join(dir, "versions", "junk"));
    expect(listVersions(dir)).toEqual(["1.0.0", "1.2.0", "1.10.0"]);
    expect(readCurrent(dir)).toBeNull();
    switchCurrent(dir, "1.0.0");
    expect(readCurrent(dir)).toEqual({ target: join(dir, "versions", "1.0.0"), version: "1.0.0" });
    switchCurrent(dir, "1.2.0");
    expect(readCurrent(dir)?.version).toBe("1.2.0");
    expect(readlinkSync(join(dir, "current"))).toBe(join("versions", "1.2.0"));
    expect(() => switchCurrent(dir, "9.9.9")).toThrow("does not exist");
    expect(() => switchCurrent(dir, "../x")).toThrow("not a version name");
    expect(readCurrent(dir)?.version).toBe("1.2.0");
    // Nothing else appeared in the install root.
    expect(listVersions(dir)).toHaveLength(3);
    removeCurrent(dir);
    expect(() => lstatSync(join(dir, "current"))).toThrow();
    expect(lstatSync(join(dir, "versions", "1.2.0")).isDirectory()).toBe(true);
  });

  it("does not read a pointer that leaves versions/", () => {
    mkdirSync(join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), join(dir, "current"));
    expect(readCurrent(dir)).toBeNull();
  });
});

describe("switchCurrent on Windows (injected platform and file functions)", () => {
  const root = "C:\\ah";
  const cur = "C:\\ah\\current";

  function fakeFs(
    options: {
      failRename?: number;
      hasCurrent?: boolean;
      hasPrev?: boolean;
      isLink?: boolean;
    } = {},
  ) {
    const calls: string[] = [];
    let renames = 0;
    const fs: LinkFs = {
      symlink: (target, path, type) => calls.push(`symlink ${type ?? "dir"} ${target} -> ${path}`),
      rename: (from, to) => {
        renames += 1;
        if (renames === options.failRename) throw new Error("locked");
        calls.push(`rename ${from} -> ${to}`);
      },
      removeLink: (path) => calls.push(`remove ${path}`),
      lexists: (path) =>
        path === cur
          ? (options.hasCurrent ?? true)
          : path === `${cur}.prev` && options.hasPrev === true,
      isDir: () => true,
      isLink: () => options.isLink ?? true,
    };
    return { calls, fs };
  }

  it("makes an absolute junction and swaps it with two renames", () => {
    const { calls, fs } = fakeFs();
    switchCurrent(root, "1.0.0", { platform: "win32", fs });
    expect(calls).toEqual([
      `remove ${cur}.new`,
      `remove ${cur}.prev`,
      `symlink junction C:\\ah\\versions\\1.0.0 -> ${cur}.new`,
      `rename ${cur} -> ${cur}.prev`,
      `rename ${cur}.new -> ${cur}`,
      `remove ${cur}.prev`,
    ]);
  });

  it("puts the previous pointer back when the second rename fails", () => {
    const { calls, fs } = fakeFs({ failRename: 2 });
    expect(() => switchCurrent(root, "1.0.0", { platform: "win32", fs })).toThrow("locked");
    expect(calls.slice(-2)).toEqual([`rename ${cur}.prev -> ${cur}`, `remove ${cur}.new`]);
  });

  it("restores an interrupted switch first, refuses a real folder, ignores a failed cleanup", () => {
    const interrupted = fakeFs({ hasCurrent: false, hasPrev: true });
    switchCurrent(root, "1.0.0", { platform: "win32", fs: interrupted.fs });
    expect(interrupted.calls[0]).toBe(`rename ${cur}.prev -> ${cur}`);
    const folder = fakeFs({ isLink: false });
    expect(() => switchCurrent(root, "1.0.0", { platform: "win32", fs: folder.fs })).toThrow(
      "not a link",
    );
    expect(folder.calls).toEqual([]);
    const cleanup = fakeFs();
    cleanup.fs.removeLink = (path) => {
      if (path.endsWith(".prev") && cleanup.calls.some((c) => c.startsWith("rename"))) {
        throw new Error("busy");
      }
    };
    expect(() => switchCurrent(root, "1.0.0", { platform: "win32", fs: cleanup.fs })).not.toThrow();
  });

  it("needs no first rename when there is no current yet", () => {
    const { calls, fs } = fakeFs({ hasCurrent: false });
    switchCurrent(root, "1.0.0", { platform: "win32", fs });
    expect(calls.filter((line) => line.startsWith("rename"))).toEqual([
      `rename ${cur}.new -> ${cur}`,
    ]);
  });
});
