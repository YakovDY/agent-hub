import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ErrorEnvelope } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allowedHostSet, originAllowed } from "../../src/api/host-guard.ts";
import { createTestApi, type TestApi } from "../support/api.ts";

/** A raw WebSocket upgrade request; resolves with the HTTP status the core answered. */
function upgrade(
  port: number,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      host: "127.0.0.1",
      port,
      path: "/api/v1/events",
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": Buffer.alloc(16, 1).toString("base64"),
        ...headers,
      },
    });
    request.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode ?? 0, body: "" });
    });
    request.on("response", (response) => {
      let body = "";
      response.on("data", (chunk) => {
        body += String(chunk);
      });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      response.on("error", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    request.on("error", reject);
    request.end();
  });
}

describe("allowed hosts and origins", () => {
  it("allows localhost and 127.0.0.1 on the API port plus config entries, case-insensitive", () => {
    const allowed = allowedHostSet(48100, ["Mac.Tailnet.ts.net:48100"]);
    expect([...allowed].sort()).toEqual(
      ["127.0.0.1:48100", "localhost:48100", "mac.tailnet.ts.net:48100"].sort(),
    );
    expect(originAllowed("http://localhost:48100", allowed)).toBe(true);
    expect(originAllowed("http://LOCALHOST:48100", allowed)).toBe(true);
    expect(originAllowed("https://mac.tailnet.ts.net:48100", allowed)).toBe(true);
    expect(originAllowed("http://localhost:5173", allowed)).toBe(false);
    expect(originAllowed("http://evil.test", allowed)).toBe(false);
    expect(originAllowed("null", allowed)).toBe(false);
    expect(originAllowed("", allowed)).toBe(false);
  });
});

describe("Host check (inject)", () => {
  let api: TestApi;
  let webDist: string;
  beforeEach(async () => {
    webDist = mkdtempSync(join(tmpdir(), "ah-web-"));
    mkdirSync(webDist, { recursive: true });
    writeFileSync(join(webDist, "index.html"), "<!doctype html><title>agent-hub</title>");
    api = await createTestApi({ webDist, allowedHosts: ["hub.example:48977"] });
  });
  afterEach(async () => {
    await api.close();
    rmSync(webDist, { recursive: true, force: true });
  });

  it("answers 421 host_not_allowed for any other Host, on every kind of path", async () => {
    for (const host of [
      "evil.test",
      "localhost:80",
      "localhost",
      "127.0.0.1:1",
      "localhost:48978",
    ]) {
      for (const [method, url] of [
        ["GET", "/api/meta"],
        ["GET", "/"],
        ["GET", "/pair"],
        ["GET", "/api/v1/devices"],
        ["POST", "/api/v1/pair"],
        ["GET", "/api/nope"],
      ] as const) {
        const response = await api.app.inject({ method, url, headers: { host } });
        expect(response.statusCode, `${host} ${method} ${url}`).toBe(421);
        expect(ErrorEnvelope.parse(response.json()).error.code).toBe("host_not_allowed");
      }
    }
  });

  it("serves allowed hosts, case-insensitive, including config allowedHosts", async () => {
    for (const host of [
      api.host,
      api.host.toUpperCase(),
      `127.0.0.1:${api.port()}`,
      "HUB.example:48977",
    ]) {
      const response = await api.app.inject({ method: "GET", url: "/api/meta", headers: { host } });
      expect(response.statusCode, host).toBe(200);
    }
  });

  it("keeps /api/meta and the shell unauthenticated, everything else on v1 needs a token", async () => {
    const meta = await api.app.inject({
      method: "GET",
      url: "/api/meta",
      headers: { host: api.host },
    });
    expect(meta.statusCode).toBe(200);
    const shell = await api.app.inject({
      method: "GET",
      url: "/settings",
      headers: { host: api.host },
    });
    expect(shell.statusCode).toBe(200);
    const devices = await api.app.inject({
      method: "GET",
      url: "/api/v1/devices",
      headers: { host: `127.0.0.1:${api.port()}` },
    });
    expect(devices.statusCode).toBe(401);
  });

  it("redirects an HTML GET/HEAD on 127.0.0.1 to the localhost origin, keeping path and query", async () => {
    for (const method of ["GET", "HEAD"] as const) {
      const response = await api.app.inject({
        method,
        url: "/pair?x=1",
        headers: { host: `127.0.0.1:${api.port()}`, accept: "text/html,application/xhtml+xml" },
      });
      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(`http://localhost:${api.port()}/pair?x=1`);
    }
    // Not HTML, an /api path or another method: no redirect.
    const asset = await api.app.inject({
      method: "GET",
      url: "/pair",
      headers: { host: `127.0.0.1:${api.port()}`, accept: "*/*" },
    });
    expect(asset.statusCode).toBe(200);
    const apiPath = await api.app.inject({
      method: "GET",
      url: "/api/meta",
      headers: { host: `127.0.0.1:${api.port()}`, accept: "text/html" },
    });
    expect(apiPath.statusCode).toBe(200);
    const onLocalhost = await api.app.inject({
      method: "GET",
      url: "/pair",
      headers: { host: api.host, accept: "text/html" },
    });
    expect(onLocalhost.statusCode).toBe(200);
  });

  it("sends no CORS headers", async () => {
    const response = await api.app.inject({
      method: "OPTIONS",
      url: "/api/v1/devices",
      headers: {
        host: api.host,
        origin: "http://evil.test",
        "access-control-request-method": "GET",
      },
    });
    expect(Object.keys(response.headers).filter((h) => h.startsWith("access-control-"))).toEqual(
      [],
    );
  });
});

describe("WebSocket upgrade checks (listened server)", () => {
  let api: TestApi;
  beforeEach(async () => {
    api = await createTestApi({ listen: true });
  });
  afterEach(() => api.close());

  it("refuses a non-matching Origin with 421 and no upgrade", async () => {
    for (const origin of ["http://evil.test", "http://localhost:5173", "null"]) {
      const result = await upgrade(api.port(), { host: api.host, origin });
      expect(result.status, origin).toBe(421);
      expect(ErrorEnvelope.parse(JSON.parse(result.body)).error.code).toBe("host_not_allowed");
    }
  });

  it("refuses a bad Host on the upgrade with 421", async () => {
    const result = await upgrade(api.port(), { host: "evil.test" });
    expect(result.status).toBe(421);
  });

  it("upgrades with a matching Origin, or with none (non-browser client)", async () => {
    expect(
      (await upgrade(api.port(), { host: api.host, origin: `http://${api.host}` })).status,
    ).toBe(101);
    expect(
      (await upgrade(api.port(), { host: api.host, origin: `http://127.0.0.1:${api.port()}` }))
        .status,
    ).toBe(101);
    expect((await upgrade(api.port(), { host: api.host })).status).toBe(101);
  });

  it("answers a plain GET on the events path with bad_request", async () => {
    const response = await fetch(`http://127.0.0.1:${api.port()}/api/v1/events`);
    expect(response.status).toBe(400);
    expect(ErrorEnvelope.parse(await response.json()).error.code).toBe("bad_request");
  });
});
