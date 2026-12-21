import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchManifest, fetchVersion, UpdateFetchError } from "./update-fetch.ts";

const PLATFORM = "linux-x64";
let dir: string;
let source: string;
let keys: string[];
let privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"];
let server: Server | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ahf-"));
  source = join(dir, "rel");
  mkdirSync(source);
  const pair = generateKeyPairSync("ed25519");
  privateKey = pair.privateKey;
  keys = [pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64")];
});
afterEach(async () => {
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = null;
  rmSync(dir, { recursive: true, force: true });
});

/** A release folder with one archive holding `top/bundle.json` (the folder name `top`). */
function release(version: string, top = version, options: { corrupt?: boolean } = {}): void {
  const build = join(dir, "build");
  rmSync(build, { recursive: true, force: true });
  mkdirSync(join(build, top), { recursive: true });
  writeFileSync(join(build, top, "bundle.json"), JSON.stringify({ schema: 1, version }));
  const name = `agent-hub-${version}-${PLATFORM}.tar.gz`;
  execFileSync("tar", ["-czf", join(source, name), "-C", build, top]);
  const bytes = execFileSync("cat", [join(source, name)]);
  const entry = {
    platform: PLATFORM,
    name,
    size: bytes.length,
    sha256: createHash("sha256")
      .update(options.corrupt ? Buffer.from("other") : bytes)
      .digest("hex"),
  };
  const manifest = Buffer.from(
    JSON.stringify({
      schema: 1,
      version,
      commit: "abcdef1",
      createdAt: "2026-12-21T10:00:00.000Z",
      settings: "a".repeat(64),
      files: [entry],
    }),
  );
  writeFileSync(join(source, "manifest.json"), manifest);
  writeFileSync(join(source, "manifest.sig"), sign(null, manifest, privateKey).toString("base64"));
}

const options = () => ({ keys, platform: PLATFORM });
const root = () => join(dir, "ir");
const leftovers = () => readdirSync(root()).filter((name) => name.startsWith("."));

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof UpdateFetchError ? error.code : String(error);
  }
  return "no error";
}

describe("fetchManifest and fetchVersion", () => {
  it("verifies, downloads and unpacks from a folder", async () => {
    release("1.2.3");
    const { manifest } = await fetchManifest(source, options());
    const got = await fetchVersion(source, manifest, root(), options());
    expect(got).toMatchObject({ version: "1.2.3", fresh: true });
    expect(existsSync(join(root(), "versions", "1.2.3", "bundle.json"))).toBe(true);
    expect(leftovers()).toEqual([]);
    expect((await fetchVersion(source, manifest, root(), options())).fresh).toBe(false);
  });

  it("reads the same files over HTTP, and says not_found for a 404", async () => {
    release("1.2.3");
    server = createServer((request, response) => {
      const file = join(source, (request.url ?? "").replace(/^\//, ""));
      if (!existsSync(file) || request.url === "/") {
        response.statusCode = 404;
        response.end();
        return;
      }
      response.end(execFileSync("cat", [file]));
    });
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", () => done()));
    const address = server.address();
    const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const { manifest } = await fetchManifest(url, options());
    expect((await fetchVersion(url, manifest, root(), options())).version).toBe("1.2.3");
    expect(await code(fetchManifest(`${url}/missing`, options()))).toBe("not_found");
  });

  it("refuses a bad signature, a wrong hash, a missing platform, no space and a wrong archive", async () => {
    release("1.2.3");
    const other = generateKeyPairSync("ed25519")
      .publicKey.export({ format: "der", type: "spki" })
      .subarray(-32)
      .toString("base64");
    expect(await code(fetchManifest(source, { ...options(), keys: [other] }))).toBe("signature");
    const { manifest } = await fetchManifest(source, options());
    expect(
      await code(
        fetchVersion(source, manifest, root(), { ...options(), platform: "darwin-arm64" }),
      ),
    ).toBe("platform");
    expect(
      await code(fetchVersion(source, manifest, root(), { ...options(), freeBytes: () => 10 })),
    ).toBe("space");
    release("1.2.4", "1.2.4", { corrupt: true });
    const bad = (await fetchManifest(source, options())).manifest;
    expect(await code(fetchVersion(source, bad, root(), options()))).toBe("hash");
    release("1.2.5", "wrong-name");
    const wrong = (await fetchManifest(source, options())).manifest;
    expect(await code(fetchVersion(source, wrong, root(), options()))).toBe("unpack");
    expect(leftovers()).toEqual([]);
    expect(readdirSync(join(root(), "versions"))).toEqual([]);
  });

  it("times the headers, then an idle body, then the whole download", async () => {
    release("1.2.3");
    const sockets = new Set<import("node:net").Socket>();
    let mode: "headers" | "idle" | "trickle" | "steady" = "steady";
    server = createServer((request, response) => {
      const name = (request.url ?? "").replace(/^\//, "");
      const file = join(source, name);
      if (name.startsWith("manifest") || mode === "steady") {
        const bytes = execFileSync("cat", [file]);
        if (!name.endsWith(".tar.gz")) return void response.end(bytes);
        // Slow but steady: five pieces, each sooner than the idle limit.
        const size = Math.ceil(bytes.length / 5);
        let at = 0;
        const timer = setInterval(() => {
          response.write(bytes.subarray(at, at + size));
          at += size;
          if (at >= bytes.length) {
            clearInterval(timer);
            response.end();
          }
        }, 40);
        return;
      }
      if (mode === "headers") return; // never answers
      response.writeHead(200);
      response.write("x");
      if (mode === "trickle") setInterval(() => response.write("x"), 30).unref();
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", () => done()));
    const address = server.address();
    const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const limits = { requestMs: 300, idleMs: 200, totalMs: 600 };
    const { manifest } = await fetchManifest(url, { ...options(), limits });
    const attempt = () => fetchVersion(url, manifest, root(), { ...options(), limits });
    mode = "headers";
    expect(await code(attempt())).toBe("network");
    mode = "idle";
    expect(await code(attempt())).toBe("network");
    mode = "trickle";
    const began = Date.now();
    expect(await code(attempt())).toBe("network");
    expect(Date.now() - began).toBeLessThan(3_000);
    mode = "steady";
    expect((await attempt()).version).toBe("1.2.3");
    expect(leftovers()).toEqual([]);
    for (const socket of sockets) socket.destroy();
  });
});
