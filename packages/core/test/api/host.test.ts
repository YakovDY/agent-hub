import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ErrorEnvelope } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loopbackHostSet, originFor, remoteHostSet } from "../../src/api/host-guard.ts";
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

describe("host sets", () => {
  it("keeps loopback names apart from the remote set (remoteOrigin host plus allowedHosts)", () => {
    expect([...loopbackHostSet(48100)].sort()).toEqual(["127.0.0.1:48100", "localhost:48100"]);
    const remote = remoteHostSet(48100, {
      remoteOrigin: "https://Desk.Tailnet.ts.net",
      allowedHosts: ["Mac.Tailnet.ts.net:48100", "localhost:48100"],
    });
    expect([...remote].sort()).toEqual(["desk.tailnet.ts.net", "mac.tailnet.ts.net:48100"]);
    expect([
      ...remoteHostSet(1, { remoteOrigin: "https://desk.ts.net:8443", allowedHosts: [] }),
    ]).toEqual(["desk.ts.net:8443"]);
    expect(originFor("remote", "desk.ts.net")).toBe("https://desk.ts.net");
    expect(originFor("local", "localhost:1")).toBe("http://localhost:1");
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
    // An Origin must name the effective origin exactly: 127.0.0.1 is not localhost.
    expect(
      (await upgrade(api.port(), { host: api.host, origin: `http://127.0.0.1:${api.port()}` }))
        .status,
    ).toBe(421);
    expect((await upgrade(api.port(), { host: api.host })).status).toBe(101);
  });

  it("answers a plain GET on the events path with bad_request", async () => {
    const response = await fetch(`http://127.0.0.1:${api.port()}/api/v1/events`);
    expect(response.status).toBe(400);
    expect(ErrorEnvelope.parse(await response.json()).error.code).toBe("bad_request");
  });
});

const REMOTE = "https://desk.e2e-tailnet.ts.net";
const REMOTE_HOST = "desk.e2e-tailnet.ts.net";

function noCors(headers: Record<string, unknown>): void {
  expect(Object.keys(headers).filter((h) => h.startsWith("access-control-"))).toEqual([]);
}

describe("remote host guard matrix (AD-71, inject)", () => {
  let api: TestApi;
  let loop: string;
  beforeEach(async () => {
    api = await createTestApi({ remoteOrigin: REMOTE });
    loop = `127.0.0.1:${api.port()}`;
  });
  afterEach(() => api.close());

  function get(headers: Record<string, string | string[]>, url = "/api/meta") {
    return api.app.inject({ method: "GET", url, headers });
  }

  async function expect421(headers: Record<string, string | string[]>, label: string) {
    const response = await get(headers);
    expect(response.statusCode, label).toBe(421);
    expect(ErrorEnvelope.parse(response.json()).error.code, label).toBe("host_not_allowed");
    noCors(response.headers);
  }

  it("variant A: serves the remote Host, with or without an equal X-Forwarded-Host", async () => {
    for (const headers of [
      { host: REMOTE_HOST },
      { host: REMOTE_HOST.toUpperCase() },
      { host: REMOTE_HOST, "x-forwarded-host": REMOTE_HOST },
    ]) {
      const response = await get(headers);
      expect(response.statusCode).toBe(200);
      noCors(response.headers);
    }
  });

  it("variant B: a loopback Host plus the remote X-Forwarded-Host is served as remote, no redirect", async () => {
    const response = await get(
      { host: loop, "x-forwarded-host": REMOTE_HOST, accept: "text/html" },
      "/pair",
    );
    // No web build in this test: the shell answers 503, but never a redirect or a 421.
    expect([200, 503]).toContain(response.statusCode);
    expect(response.headers.location).toBeUndefined();
    noCors(response.headers);
  });

  it("variant B with trustForwardedHost off is 421; variant A is still served", async () => {
    await api.close();
    api = await createTestApi({ remoteOrigin: REMOTE, trustForwardedHost: false });
    loop = `127.0.0.1:${api.port()}`;
    await expect421({ host: loop, "x-forwarded-host": REMOTE_HOST }, "B, trust off");
    expect((await get({ host: REMOTE_HOST })).statusCode).toBe(200);
    expect((await get({ host: loop })).statusCode).toBe(200);
  });

  it("refuses unknown hosts, mismatched, loopback, duplicate and comma-separated forwarded hosts", async () => {
    await expect421({ host: "evil.example" }, "unknown host");
    await expect421({ host: "evil.example", "x-forwarded-host": REMOTE_HOST }, "evil + xfh");
    await expect421({ host: REMOTE_HOST, "x-forwarded-host": "other.example" }, "xfh mismatch");
    await expect421({ host: loop, "x-forwarded-host": `localhost:${api.port()}` }, "loopback xfh");
    await expect421({ host: loop, "x-forwarded-host": "evil.example" }, "evil xfh");
    await expect421({ host: loop, "x-forwarded-host": [REMOTE_HOST, REMOTE_HOST] }, "two xfh");
    await expect421({ host: loop, "x-forwarded-host": `${REMOTE_HOST}, evil.example` }, "comma");
    await expect421(
      { host: REMOTE_HOST, "x-forwarded-host": `${REMOTE_HOST},${REMOTE_HOST}` },
      "comma A",
    );
    await expect421({ host: `${REMOTE_HOST}:443` }, "remote host with a port");
  });

  it("a local HTML GET on 127.0.0.1 still redirects to localhost", async () => {
    const response = await get({ host: loop, accept: "text/html" }, "/pair");
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(`http://localhost:${api.port()}/pair`);
  });

  it("accepts the matching Origin on POST and refuses others with 421, pair routes included", async () => {
    for (const [headers, origin, status] of [
      [{ host: REMOTE_HOST }, REMOTE, 401],
      [{ host: REMOTE_HOST }, `http://${REMOTE_HOST}`, 421],
      [{ host: REMOTE_HOST }, "https://evil.example", 421],
      [{ host: REMOTE_HOST }, "null", 421],
      [{ host: loop, "x-forwarded-host": REMOTE_HOST }, REMOTE, 401],
      [{ host: loop, "x-forwarded-host": REMOTE_HOST }, `http://${loop}`, 421],
      [{ host: api.host }, `http://${api.host}`, 401],
      [{ host: api.host }, `https://${api.host}`, 421],
    ] as const) {
      for (const url of [
        "/api/v1/pair",
        "/api/v1/auth/challenge",
        "/api/v1/commands/devices.revoke",
      ]) {
        const response = await api.app.inject({
          method: "POST",
          url,
          headers: { ...headers, origin },
          payload: {},
        });
        // Unauthenticated routes answer 400/401 on an empty body; only 421 is the guard's.
        if (status === 421) expect(response.statusCode, `${origin} ${url}`).toBe(421);
        else expect(response.statusCode, `${origin} ${url}`).not.toBe(421);
        noCors(response.headers);
      }
    }
  });

  it("ignores Tailscale identity headers: no token, no access", async () => {
    const response = await get(
      { host: REMOTE_HOST, "tailscale-user-login": "me@example.com", "tailscale-user-name": "Me" },
      "/api/v1/snapshot",
    );
    expect(response.statusCode).toBe(401);
    const command = await api.app.inject({
      method: "POST",
      url: "/api/v1/commands/devices.revoke",
      headers: { host: REMOTE_HOST, origin: REMOTE, "tailscale-user-login": "me@example.com" },
      payload: { commandId: "cmd_x", deviceId: "dev_x" },
    });
    expect(command.statusCode).toBe(401);
  });

  it("logs no host or origin values", async () => {
    await get({ host: "evil-marker.example" });
    expect(api.logLines.join("\n")).not.toContain("evil-marker");
  });
});

describe("remote WebSocket upgrades (listened server)", () => {
  let api: TestApi;
  beforeEach(async () => {
    api = await createTestApi({ listen: true, remoteOrigin: REMOTE });
  });
  afterEach(() => api.close());

  it("upgrades on variants A and B with the remote Origin, refuses any other with 421", async () => {
    const loop = `127.0.0.1:${api.port()}`;
    for (const base of [{ host: REMOTE_HOST }, { host: loop, "x-forwarded-host": REMOTE_HOST }]) {
      expect((await upgrade(api.port(), { ...base, origin: REMOTE })).status).toBe(101);
      expect((await upgrade(api.port(), { ...base })).status).toBe(101);
      for (const origin of [`http://${REMOTE_HOST}`, "https://evil.example", "null"]) {
        const result = await upgrade(api.port(), { ...base, origin });
        expect(result.status, origin).toBe(421);
        expect(ErrorEnvelope.parse(JSON.parse(result.body)).error.code).toBe("host_not_allowed");
      }
    }
    expect((await upgrade(api.port(), { host: "evil.example", origin: REMOTE })).status).toBe(421);
  });
});
