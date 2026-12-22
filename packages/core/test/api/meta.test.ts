import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { ErrorEnvelope, Meta } from "@agent-hub/contract";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestApi, META, type TestApi } from "../support/api.ts";

function expectNoCors(headers: Record<string, unknown>): void {
  expect(Object.keys(headers).filter((name) => name.startsWith("access-control-"))).toEqual([]);
}

function expectEnvelope(body: string, code: string): void {
  const parsed = ErrorEnvelope.parse(JSON.parse(body));
  expect(parsed.error.code).toBe(code);
  expect(parsed.error.message.length).toBeGreaterThan(0);
}

describe("interface API basics", () => {
  let dir: string;
  let webDist: string;
  let app: FastifyInstance;
  let api: TestApi | undefined;

  async function build(dist: string, listen = false): Promise<FastifyInstance> {
    api = await createTestApi({ webDist: dist, listen });
    return api.app;
  }

  /** `inject` with the allowed Host (it defaults to `localhost:80`, which the guard refuses). */
  function inject(options: InjectOptions) {
    return app.inject({ ...options, headers: { host: api?.host ?? "", ...options.headers } });
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-hub-api-"));
    webDist = join(dir, "web-dist");
    mkdirSync(join(webDist, "icons"), { recursive: true });
    writeFileSync(join(webDist, "index.html"), "<!doctype html><title>agent-hub</title>");
    writeFileSync(join(webDist, "sw.js"), "// sw");
    writeFileSync(join(webDist, "manifest.webmanifest"), '{"name":"agent-hub"}');
    writeFileSync(join(webDist, "icons", "icon-192.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });
  afterEach(async () => {
    await api?.close();
    api = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  it("serves GET /api/meta matching the contract, without CORS headers", async () => {
    app = await build(webDist);
    const response = await inject({
      method: "GET",
      url: "/api/meta",
      headers: { origin: api?.host ? `http://${api.host}` : "" },
    });
    expect(response.statusCode).toBe(200);
    expect(Meta.parse(response.json())).toEqual(META);
    expectNoCors(response.headers);
    // A foreign Origin is refused on every request (AD-71), still without CORS headers.
    const foreign = await inject({
      method: "GET",
      url: "/api/meta",
      headers: { origin: "http://evil.example" },
    });
    expect(foreign.statusCode).toBe(421);
    expectNoCors(foreign.headers);
  });

  it("answers an unknown /api path with the not_found envelope", async () => {
    app = await build(webDist);
    for (const [method, url] of [
      ["GET", "/api/nope"],
      ["GET", "/api"],
      ["POST", "/api/v1/snapshot"],
      ["DELETE", "/api/meta"],
    ] as const) {
      const response = await inject({ method, url });
      expect(response.statusCode, `${method} ${url}`).toBe(404);
      expectEnvelope(response.body, "not_found");
      expectNoCors(response.headers);
    }
  });

  it("refuses a declared body over 64 KiB with bad_request", async () => {
    app = await build(webDist);
    const big = JSON.stringify({ x: "a".repeat(70 * 1024) });
    for (const url of ["/api/meta", "/api/nope", "/anything"]) {
      const response = await inject({
        method: "POST",
        url,
        payload: big,
        headers: { "content-type": "application/json" },
      });
      expect(response.statusCode, url).toBe(400);
      expectEnvelope(response.body, "bad_request");
    }
  });

  it("maps framework 4xx to bad_request (streamed body, bad JSON) and 5xx to internal", async () => {
    app = await build(webDist);
    app.post("/api/test-echo", async (request) => ({ ok: request.body !== undefined }));
    app.get("/api/test-throw", async () => {
      throw new Error("boom");
    });
    const declaredLengths: Array<string | undefined> = [];
    app.addHook("onRequest", async (request) => {
      declaredLengths.push(request.headers["content-length"]);
    });

    const streamed = await inject({
      method: "POST",
      url: "/api/test-echo",
      payload: Readable.from([Buffer.alloc(40 * 1024, 97), Buffer.alloc(40 * 1024, 97)]),
      headers: { "content-type": "application/json" },
    });
    expect(declaredLengths[0]).toBeUndefined(); // really streamed: no declared length
    expect(streamed.statusCode).toBe(400);
    expectEnvelope(streamed.body, "bad_request");

    const streamedUnknown = await inject({
      method: "POST",
      url: "/api/nope",
      payload: Readable.from([Buffer.alloc(40 * 1024, 97), Buffer.alloc(40 * 1024, 97)]),
      headers: { "content-type": "application/json" },
    });
    expect(streamedUnknown.statusCode).toBe(400);
    expectEnvelope(streamedUnknown.body, "bad_request");

    const smallUnknown = await inject({ method: "POST", url: "/api/nope", payload: { a: 1 } });
    expect(smallUnknown.statusCode).toBe(404);
    expectEnvelope(smallUnknown.body, "not_found");

    const badJson = await inject({
      method: "POST",
      url: "/api/test-echo",
      payload: "{nope",
      headers: { "content-type": "application/json" },
    });
    expect(badJson.statusCode).toBe(400);
    expectEnvelope(badJson.body, "bad_request");

    const small = await inject({ method: "POST", url: "/api/test-echo", payload: { a: 1 } });
    expect(small.statusCode).toBe(200);

    const thrown = await inject({ method: "GET", url: "/api/test-throw" });
    expect(thrown.statusCode).toBe(500);
    expectEnvelope(thrown.body, "internal");
  });

  it("refuses a long streamed body as soon as it passes the cap, over a real socket", async () => {
    app = await build(webDist, true);
    const port = api?.port() ?? 0;

    const total = 1000; // 64 MiB if fully sent; the answer must come long before that
    let written = 0;
    const result = await new Promise<{ status: number; written: number; body: string }>(
      (resolve, reject) => {
        const request = httpRequest({
          host: "127.0.0.1",
          port,
          method: "POST",
          path: "/api/nope",
          // No content type: Fastify does not parse it, so the not-found handler must measure it.
          headers: { "transfer-encoding": "chunked" },
        });
        let answered = false;
        request.on("response", (response) => {
          answered = true;
          const writtenAtResponse = written;
          let body = "";
          response.on("data", (chunk) => {
            body += String(chunk);
          });
          response.on("end", () => {
            request.destroy();
            resolve({ status: response.statusCode ?? 0, written: writtenAtResponse, body });
          });
        });
        request.on("error", (error) => {
          if (!answered) reject(error);
        });
        const pump = () => {
          if (answered || written >= total) return;
          written += 1;
          request.write(Buffer.alloc(64 * 1024, 97), () => setTimeout(pump, 2));
        };
        pump();
      },
    );
    expect(result.status).toBe(400);
    expectEnvelope(result.body, "bad_request");
    expect(result.written).toBeLessThan(total);
  });

  it("serves the web shell with an SPA fallback and the PWA files as files", async () => {
    app = await build(webDist);
    for (const url of [
      "/",
      "/projects/prj_1/history",
      "/settings",
      "/sessions/pc%3Ap.codex.s1",
      "/m/s/pc:p.codex.s1",
    ]) {
      const response = await inject({ method: "GET", url });
      expect(response.statusCode, url).toBe(200);
      expect(response.headers["content-type"]).toMatch(/text\/html/);
      expect(response.body).toContain("<title>agent-hub</title>");
      expectNoCors(response.headers);
    }
    const manifest = await inject({ method: "GET", url: "/manifest.webmanifest" });
    expect(manifest.statusCode).toBe(200);
    expect(manifest.json()).toEqual({ name: "agent-hub" });
    const sw = await inject({ method: "GET", url: "/sw.js" });
    expect(sw.statusCode).toBe(200);
    expect(sw.headers["content-type"]).toMatch(/javascript/);
    expect(sw.headers["cache-control"]).toBe("no-cache");
    const icon = await inject({ method: "GET", url: "/icons/icon-192.png" });
    expect(icon.statusCode).toBe(200);
    expect(icon.headers["content-type"]).toBe("image/png");

    for (const url of ["/assets/index-oldhash.js", "/icons/icon-193.png", "/settings/x.css?v=1"]) {
      const missing = await inject({ method: "GET", url });
      expect(missing.statusCode, url).toBe(404);
      expect(missing.body).not.toContain("<title>agent-hub</title>");
    }

    const api = await inject({ method: "GET", url: "/api/nope" });
    expect(api.statusCode).toBe(404);
    expectEnvelope(api.body, "not_found");
  });

  it("serves a web build made while the core runs: new shell and its new hashed assets", async () => {
    mkdirSync(join(webDist, "assets"));
    writeFileSync(join(webDist, "assets", "index-old.js"), "old");
    app = await build(webDist);
    // `vite build` empties dist and writes new hashed names.
    rmSync(join(webDist, "assets"), { recursive: true });
    mkdirSync(join(webDist, "assets"));
    writeFileSync(join(webDist, "assets", "index-new.js"), "new");
    writeFileSync(join(webDist, "index.html"), "<!doctype html><title>agent-hub</title>new");

    const shell = await inject({ method: "GET", url: "/" });
    expect(shell.statusCode).toBe(200);
    expect(shell.body).toContain("new");
    expect(shell.headers["cache-control"]).toBe("no-cache");
    const asset = await inject({ method: "GET", url: "/assets/index-new.js" });
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toBe("new");
    const gone = await inject({ method: "GET", url: "/assets/index-old.js" });
    expect(gone.statusCode).toBe(404);
    for (const url of ["/assets", "/assets/"]) {
      const dirPath = await inject({ method: "GET", url });
      expect(dirPath.statusCode, url).toBe(200);
      expect(dirPath.body, url).toContain("<title>agent-hub</title>");
    }
  });

  it("answers 503 for web paths when the client is not built, and still serves /api/meta", async () => {
    app = await build(join(dir, "missing"));
    const page = await inject({ method: "GET", url: "/" });
    expect(page.statusCode).toBe(503);
    expect(page.headers["content-type"]).toMatch(/text\/plain/);
    const meta = await inject({ method: "GET", url: "/api/meta" });
    expect(meta.statusCode).toBe(200);
  });
});
