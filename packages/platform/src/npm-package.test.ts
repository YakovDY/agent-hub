/** FB-105: a version folder becomes complete from a local registry or a file, or nothing changes. */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  completeVersion,
  type NpmFetchOptions,
  npmRegistry,
  npmWayOut,
  pruneNpmFiles,
  readNpmPins,
  readPackageTar,
  SDK_PACKAGE,
} from "./npm-package.ts";
import { UpdateFetchError } from "./update-error.ts";

const NAME = "claude-agent-sdk-0.3.333.tgz";

/** One tar entry: a ustar header and its padded data. */
function entry(name: string, data = "", type = "0", mode = 0o644): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write(`${mode.toString(8).padStart(7, "0")}\0`, 100);
  header.write(`${Buffer.byteLength(data).toString(8).padStart(11, "0")}\0`, 124);
  header.fill(" ", 148, 156);
  header.write(type, 156);
  header.write("ustar\0", 257);
  const sum = header.reduce((all, byte) => all + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const body = Buffer.alloc(Math.ceil(Buffer.byteLength(data) / 512) * 512);
  body.write(data);
  return Buffer.concat([header, body]);
}
const tgz = (...entries: Buffer[]): Buffer =>
  gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));

const manifest = (version = "0.3.333") =>
  JSON.stringify({ name: SDK_PACKAGE, version, type: "module" });
const good = tgz(
  entry("package/package.json", manifest()),
  entry("package/sdk.mjs", "export const query = 1;\n"),
  entry("package/bin/tool", "#!/bin/sh\n", "0", 0o755),
);
const integrity = (bytes: Buffer) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

let dir: string;
let versionDir: string;
let server: Server | null = null;
let requests: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ahn-"));
  versionDir = join(dir, "ir", "versions", "9.9.9");
  mkdirSync(join(versionDir, "node_modules", "@anthropic-ai", "sdk"), { recursive: true });
  pin(good);
  requests = [];
});
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = null;
  rmSync(dir, { recursive: true, force: true });
});

function pin(bytes: Buffer, npm?: unknown): void {
  writeFileSync(
    join(versionDir, "bundle.json"),
    JSON.stringify({
      schema: 1,
      version: "9.9.9",
      npm: npm ?? [{ name: SDK_PACKAGE, version: "0.3.333", integrity: integrity(bytes) }],
    }),
  );
}

type Answer = Buffer | number | "stall";
async function registry(answer: Answer): Promise<string> {
  server = createServer((request, response) => {
    requests.push(request.url ?? "");
    if (typeof answer === "number") {
      response.statusCode = answer;
      response.end();
    } else if (answer === "stall") {
      response.writeHead(200);
      response.write("x");
    } else response.end(answer);
  });
  await new Promise<void>((done) => server?.listen(0, "127.0.0.1", () => done()));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

const target = () => join(versionDir, "node_modules", "@anthropic-ai", "claude-agent-sdk");
const kept = () => join(dir, "ir", "npm", NAME);
const scope = () => readdirSync(join(versionDir, "node_modules", "@anthropic-ai")).sort();

async function failure(options: NpmFetchOptions): Promise<UpdateFetchError> {
  try {
    await completeVersion(versionDir, options);
  } catch (error) {
    // Nothing new outside npm/, whatever went wrong.
    expect(scope()).toEqual(["sdk"]);
    return error as UpdateFetchError;
  }
  throw new Error("no error");
}

describe("completeVersion", () => {
  it("fetches from the registry, keeps the file, and a second call makes no request", async () => {
    const url = await registry(good);
    const from: string[] = [];
    const options = {
      registry: `${url}/`,
      onFetch: (info: { from: string }) => from.push(info.from),
    };
    const first = await completeVersion(versionDir, options);
    expect(first.fetched).toEqual([`${SDK_PACKAGE}@0.3.333`]);
    expect(requests).toEqual([`/${SDK_PACKAGE}/-/${NAME}`]);
    expect(from).toEqual([`${url}/${SDK_PACKAGE}/-/${NAME}`]);
    expect(readFileSync(join(target(), "sdk.mjs"), "utf8")).toContain("query");
    expect(readFileSync(kept()).equals(good)).toBe(true);
    expect(scope()).toEqual(["claude-agent-sdk", "sdk"]);
    expect((await completeVersion(versionDir, options)).fetched).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  it("takes the file kept in npm/, and the folder given before it, without a request", async () => {
    const url = await registry(500);
    mkdirSync(join(dir, "ir", "npm"), { recursive: true });
    writeFileSync(kept(), good);
    await completeVersion(versionDir, { registry: url });
    rmSync(target(), { recursive: true });
    rmSync(join(dir, "ir", "npm"), { recursive: true });
    mkdirSync(join(dir, "from"));
    writeFileSync(join(dir, "from", NAME), good);
    await completeVersion(versionDir, { registry: url, folder: join(dir, "from") });
    expect(requests).toEqual([]);
    expect(existsSync(kept())).toBe(true);
  });

  it("replaces a package of another version", async () => {
    mkdirSync(target(), { recursive: true });
    writeFileSync(join(target(), "package.json"), manifest("0.0.1"));
    writeFileSync(join(target(), "old"), "");
    await completeVersion(versionDir, { registry: await registry(good) });
    expect(existsSync(join(target(), "old"))).toBe(false);
    expect(scope()).toEqual(["claude-agent-sdk", "sdk"]);
  });

  it("two calls at once both succeed with one folder", async () => {
    const options = { registry: await registry(good) };
    await Promise.all([completeVersion(versionDir, options), completeVersion(versionDir, options)]);
    expect(scope()).toEqual(["claude-agent-sdk", "sdk"]);
  });

  it("leaves a folder without a pin alone, and a checkout", async () => {
    writeFileSync(join(versionDir, "bundle.json"), '{"schema":1,"version":"9.9.9"}');
    expect(await completeVersion(versionDir, { registry: "http://127.0.0.1:1" })).toEqual({
      fetched: [],
    });
    expect(await completeVersion(join(dir, "checkout"))).toEqual({ fetched: [] });
    expect(scope()).toEqual(["sdk"]);
  });

  it("refuses a pin that is not exactly the one package", () => {
    const one = { name: SDK_PACKAGE, version: "0.3.333", integrity: integrity(good) };
    for (const npm of [
      "x",
      [one, one],
      [{ ...one, name: "left-pad" }],
      [{ ...one, version: "../1" }],
      [{ ...one, integrity: "sha1-abc" }],
    ]) {
      pin(good, npm);
      expect(() => readNpmPins(versionDir)).toThrow(UpdateFetchError);
    }
  });

  it("says npm_not_found, npm_network and npm_hash, with the way out", async () => {
    for (const [answer, code] of [
      [404, "npm_not_found"],
      [500, "npm_network"],
      [Buffer.from("other"), "npm_hash"],
      [good.subarray(0, good.length - 5), "npm_hash"],
      ["stall", "npm_network"],
    ] as const) {
      const url = await registry(answer);
      const error = await failure({ registry: url, limits: { idleMs: 200, npmTotalMs: 1000 } });
      expect(error.code).toBe(code);
      expect(npmWayOut(error, "agent-hub update")).toContain(
        `download ${url}/${SDK_PACKAGE}/-/${NAME} yourself, save it as ${kept()}`,
      );
      expect(existsSync(kept())).toBe(false);
      server?.closeAllConnections();
      await new Promise<void>((done) => server?.close(() => done()));
    }
    server = null;
    expect((await failure({ registry: "http://127.0.0.1:1" })).code).toBe("npm_network");
    expect((await failure({ registry: "file:///etc" })).code).toBe("npm_network");
  });

  it("refuses an oversized answer and a full disk", async () => {
    const url = await registry(good);
    const big = await failure({ registry: url, limits: { npmBytes: 10 } });
    expect(big.message).toContain("larger");
    expect((await failure({ registry: url, freeBytes: () => 10 })).code).toBe("space");
  });

  it("passes over a wrong local file, and replaces the one kept in npm/", async () => {
    mkdirSync(join(dir, "from", NAME), { recursive: true });
    mkdirSync(join(dir, "ir", "npm"), { recursive: true });
    writeFileSync(kept(), good.subarray(0, 40));
    const url = await registry(good);
    await completeVersion(versionDir, { registry: url, folder: join(dir, "from") });
    expect(requests).toHaveLength(1);
    expect(readFileSync(join(target(), "sdk.mjs"), "utf8")).toContain("query");
    expect(readFileSync(kept()).equals(good)).toBe(true);
  });

  it("names a wrong local file by its path when npm does not answer either", async () => {
    mkdirSync(join(dir, "from"));
    writeFileSync(join(dir, "from", NAME), "wrong");
    const error = await failure({ registry: await registry(500), folder: join(dir, "from") });
    expect(error.code).toBe("npm_hash");
    expect(error.message).toContain(join(dir, "from", NAME));
    expect(error.message).toContain("answered 500");
  });

  it("a package that does not hold the pinned version is not placed", async () => {
    const other = tgz(entry("package/package.json", manifest("0.0.1")));
    pin(other);
    expect((await failure({ registry: await registry(other) })).code).toBe("unpack");
  });
});

describe("readPackageTar", () => {
  const ok = entry("package/package.json", manifest());
  it.each([
    ["..", tgz(ok, entry("package/../x", "1"))],
    ["an absolute name", tgz(ok, entry("/etc/x", "1"))],
    ["a name outside package/", tgz(ok, entry("other/x", "1"))],
    ["a backslash", tgz(ok, entry("package\\x", "1"))],
    ["a link", tgz(ok, entry("package/x", "", "2"))],
    ["a hard link", tgz(ok, entry("package/x", "", "1"))],
    ["a folder", tgz(ok, entry("package/x/", "", "5"))],
    ["a long name record", tgz(ok, entry("package/x", "1", "L"))],
    ["the same file twice", tgz(ok, ok)],
    ["no file", tgz()],
    ["a cut gzip", good.subarray(0, good.length - 8)],
    ["a cut tar", gzipSync(ok)],
    ["a damaged header", tgz(Buffer.alloc(512, 1))],
  ])("refuses %s", (_, bytes) => {
    expect(() => readPackageTar(bytes)).toThrow(UpdateFetchError);
  });

  it("refuses more than the limit", () => {
    expect(() => readPackageTar(good, 10)).toThrow(/too large/);
    expect(() => readPackageTar(gzipSync(Buffer.alloc(30 * 1024 * 1024)), 10)).toThrow(/too large/);
  });
});

describe("pruneNpmFiles and npmRegistry", () => {
  it("removes the files no installed version pins", () => {
    mkdirSync(join(dir, "ir", "npm"), { recursive: true });
    for (const name of [NAME, "claude-agent-sdk-0.1.0.tgz", ".ab.part", "mine.txt"]) {
      writeFileSync(join(dir, "ir", "npm", name), "x");
    }
    pruneNpmFiles(join(dir, "ir"));
    expect(readdirSync(join(dir, "ir", "npm")).sort()).toEqual([NAME, "mine.txt"]);
  });

  it("the config first, then the environment, then npm", () => {
    const env = { AGENT_HUB_NPM_REGISTRY: "http://env" };
    expect(npmRegistry("http://config", env)).toBe("http://config");
    expect(npmRegistry(undefined, env)).toBe("http://env");
    expect(npmRegistry(undefined, {})).toBe("https://registry.npmjs.org");
  });
});
