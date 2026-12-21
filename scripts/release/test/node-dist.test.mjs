import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fetchNode } from "../lib/node-dist.mjs";
import { zipChunks } from "../lib/zip.mjs";
import { put, tmp } from "./support/fake-repo.mjs";

const dirs = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const sha = (b) => createHash("sha256").update(b).digest("hex");
const serve = (bytes) => async () => new Response(bytes);

describe("the Node pin", () => {
  it("pins every platform of a release, linux-arm64 included, with a full SHA-256", async () => {
    const { readNodePin } = await import("../lib/node-dist.mjs");
    const pin = readNodePin();
    const { DEFAULT_PLATFORMS } = await import("../build.mjs");
    for (const platform of DEFAULT_PLATFORMS) {
      expect(pin.platforms[platform]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(pin.platforms["linux-arm64"].file).toBe(`node-v${pin.version}-linux-arm64.tar.gz`);
  });
});

describe("fetchNode", () => {
  it("downloads, checks the hash, extracts only the binary and the licence from a zip", async () => {
    const zip = Buffer.concat(
      zipChunks(
        [
          { name: "node-v1.0.0-win-x64/node.exe", data: Buffer.from("EXE"), mode: 0o755 },
          { name: "node-v1.0.0-win-x64/LICENSE", data: Buffer.from("LIC"), mode: 0o644 },
          { name: "node-v1.0.0-win-x64/npm.cmd", data: Buffer.from("npm"), mode: 0o644 },
        ],
        0,
      ),
    );
    const cache = tmp();
    dirs.push(cache);
    const pin = {
      version: "1.0.0",
      platforms: { "win32-x64": { file: "node-v1.0.0-win-x64.zip", sha256: sha(zip) } },
    };
    const node = await fetchNode("win32-x64", { pin, cache, fetchImpl: serve(zip) });
    expect(readFileSync(node.binary, "utf8")).toBe("EXE");
    expect(readFileSync(node.license, "utf8")).toBe("LIC");
    // A second call needs no network.
    const again = await fetchNode("win32-x64", {
      pin,
      cache,
      fetchImpl: () => Promise.reject(new Error("offline")),
    });
    expect(readFileSync(again.binary, "utf8")).toBe("EXE");
    expect(again.binary).not.toBe(node.binary);
  });

  it("refuses a download whose hash is not the pinned one, and keeps nothing", async () => {
    const cache = tmp();
    dirs.push(cache);
    const pin = {
      version: "1.0.0",
      platforms: { "win32-x64": { file: "node-v1.0.0-win-x64.zip", sha256: "0".repeat(64) } },
    };
    await expect(
      fetchNode("win32-x64", { pin, cache, fetchImpl: serve(Buffer.from("evil")) }),
    ).rejects.toThrow(/pinned/);
    await expect(
      fetchNode("win32-x64", { pin, cache, fetchImpl: serve(Buffer.from("evil")) }),
    ).rejects.toThrow(/pinned/);
  });

  it("extracts the binary from a tar.gz with the system tar", async () => {
    const src = tmp();
    dirs.push(src);
    put(join(src, "node-v1.0.0-linux-x64", "bin", "node"), "BIN", 0o755);
    put(join(src, "node-v1.0.0-linux-x64", "LICENSE"), "LIC");
    put(join(src, "node-v1.0.0-linux-x64", "include", "big.h"), "H");
    const archive = join(src, "a.tar.gz");
    spawnSync("tar", ["-czf", archive, "-C", src, "node-v1.0.0-linux-x64"]);
    const bytes = readFileSync(archive);
    const cache = tmp();
    dirs.push(cache);
    const pin = {
      version: "1.0.0",
      platforms: { "linux-x64": { file: "node-v1.0.0-linux-x64.tar.gz", sha256: sha(bytes) } },
    };
    const node = await fetchNode("linux-x64", { pin, cache, fetchImpl: serve(bytes) });
    expect(readFileSync(node.binary, "utf8")).toBe("BIN");
    expect(readFileSync(node.license, "utf8")).toBe("LIC");
    writeFileSync(join(cache, "marker"), "");
  });
});
