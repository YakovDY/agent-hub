import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requestShutdown } from "../src/admin-client.ts";

describe("requestShutdown", () => {
  let dir: string;
  let sock: string;
  let server: Server | null = null;
  const seen: string[] = [];

  async function serve(handler: (method: string, url: string) => [number, unknown]) {
    server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      const [status, body] = handler(req.method ?? "", req.url ?? "");
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server?.listen(sock, resolve));
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-adm-"));
    sock = join(dir, "admin.sock");
    seen.length = 0;
  });
  afterEach(async () => {
    if (server) await new Promise((resolve) => server?.close(resolve));
    server = null;
    rmSync(dir, { recursive: true, force: true });
  });

  const opts = (identities: string[]) => {
    let i = 0;
    return {
      socketPath: sock,
      startTimeOf: async () => "T1",
      identify: (async () => identities[Math.min(i++, identities.length - 1)]) as never,
      sleep: async () => {},
    };
  };

  it("is not_running without a socket", async () => {
    expect(await requestShutdown(opts(["gone"]))).toBe("not_running");
  });

  it("throws, never not_running, when a core is there but still boots or does not answer well", async () => {
    await serve((_m, url) =>
      url.endsWith("status") ? [200, { pid: 4242 }] : [503, { error: { code: "internal" } }],
    );
    await expect(requestShutdown(opts(["same"]))).rejects.toMatchObject({ status: 503 });
  });

  it("sends the request and waits until the pid is gone", async () => {
    await serve((_m, url) => (url.endsWith("status") ? [200, { pid: 4242 }] : [202, {}]));
    expect(await requestShutdown(opts(["same", "unknown", "gone"]))).toBe("stopped");
    expect(seen).toEqual(["GET /admin/v1/status", "POST /admin/v1/shutdown"]);
  });

  it("takes a reused pid (other) as stopped", async () => {
    await serve((_m, url) => (url.endsWith("status") ? [200, { pid: 4242 }] : [202, {}]));
    expect(await requestShutdown(opts(["other"]))).toBe("stopped");
  });

  it("is unsupported on 404 of an older core", async () => {
    await serve((_m, url) =>
      url.endsWith("status") ? [200, { pid: 4242 }] : [404, { error: { code: "not_found" } }],
    );
    expect(await requestShutdown(opts(["same"]))).toBe("unsupported");
  });

  it("times out while the core stays", async () => {
    await serve((_m, url) => (url.endsWith("status") ? [200, { pid: 4242 }] : [202, {}]));
    let t = 0;
    const result = await requestShutdown({
      ...opts(["same"]),
      timeoutMs: 1000,
      now: () => (t += 400),
    });
    expect(result).toBe("timeout");
  });
});
