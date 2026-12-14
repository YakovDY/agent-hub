import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONTENT_SECURITY_POLICY } from "../../src/api/server.ts";
import { createTestApi, type TestApi } from "../support/api.ts";

/** AD-80: security headers on every response, `no-store` on `/api/`. */
describe("security headers", () => {
  let api: TestApi;
  let webDist: string;
  beforeEach(async () => {
    webDist = mkdtempSync(join(tmpdir(), "ah-headers-"));
    mkdirSync(join(webDist, "assets"), { recursive: true });
    writeFileSync(join(webDist, "index.html"), "<!doctype html><title>agent-hub</title>");
    writeFileSync(join(webDist, "sw.js"), "// sw");
    writeFileSync(join(webDist, "assets", "app.js"), "export {};");
    api = await createTestApi({ webDist });
  });
  afterEach(async () => {
    await api.close();
    rmSync(webDist, { recursive: true, force: true });
  });

  function expectHeaders(headers: Record<string, unknown>, label: string): void {
    expect(headers["content-security-policy"], label).toBe(CONTENT_SECURITY_POLICY);
    expect(headers["x-content-type-options"], label).toBe("nosniff");
    expect(headers["referrer-policy"], label).toBe("no-referrer");
  }

  it("uses exactly the AD-80 policy", () => {
    expect(CONTENT_SECURITY_POLICY).toBe(
      "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
  });

  it("covers the shell, a static file, an API response and error answers", async () => {
    for (const [url, host] of [
      ["/settings", api.host],
      ["/", api.host],
      ["/assets/app.js", api.host],
      ["/sw.js", api.host],
      ["/api/meta", api.host],
      ["/api/v1/devices", api.host], // 401
      ["/api/nope", api.host], // 404
      ["/missing.png", api.host], // 404
      ["/api/meta", "evil.example"], // 421
    ] as const) {
      const response = await api.app.inject({ method: "GET", url, headers: { host } });
      expectHeaders(response.headers, `${host}${url} ${response.statusCode}`);
      if (url.startsWith("/api/")) {
        expect(response.headers["cache-control"], url).toBe("no-store");
      }
    }
  });

  it("keeps no-cache on the service worker and the shell", async () => {
    for (const url of ["/sw.js", "/index.html", "/settings"]) {
      const response = await api.app.inject({ method: "GET", url, headers: { host: api.host } });
      expect(response.headers["cache-control"], url).toBe("no-cache");
    }
  });

  it("gives a bare 421 the headers (the artifact sandbox policy is asserted in artifacts.test.ts)", async () => {
    const response = await api.app.inject({
      method: "POST",
      url: "/api/v1/pair",
      headers: { host: api.host, origin: "http://evil.example" },
      payload: {},
    });
    expect(response.statusCode).toBe(421);
    expectHeaders(response.headers, "421");
    expect(response.headers["cache-control"]).toBe("no-store");
  });
});
