import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pipeIpc } from "../../../test-support/pipe-ipc.ts";
import { adminRequest, requestShutdown } from "../src/admin-client.ts";
import { pairCommand } from "../src/commands/pair.ts";
import { statusCommand } from "../src/commands/status.ts";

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

describe("admin requests over a pipe (win32)", () => {
  let dir: string;
  let sock: string;
  let server: ReturnType<ReturnType<typeof pipeIpc>["createServer"]> | null = null;
  let http: Server | null = null;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-adp-"));
    sock = join(dir, "admin.sock");
  });
  afterEach(async () => {
    if (server) await new Promise((resolve) => server?.close(resolve));
    http?.close();
    server = null;
    http = null;
    rmSync(dir, { recursive: true, force: true });
  });

  const opts = (ipc: ReturnType<typeof pipeIpc>, identities: string[]) => {
    let i = 0;
    return {
      socketPath: sock,
      ipc,
      startTimeOf: async () => "T1",
      identify: (async () => identities[Math.min(i++, identities.length - 1)]) as never,
      sleep: async () => {},
    };
  };

  it("answers through the endpoint file and the handshake", async () => {
    const ipc = pipeIpc(dir);
    const address = ipc.newPipeName("admin");
    const token = "a".repeat(40);
    http = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ pid: 4242, url: req.url }));
    });
    server = ipc.createServer({
      address,
      token,
      onConnection: (socket) => http?.emit("connection", socket),
    });
    await ipc.listen(server, address);
    ipc.publish(sock, { address, token });
    expect(await adminRequest("GET", "/admin/v1/status", { socketPath: sock, ipc })).toEqual({
      pid: 4242,
      url: "/admin/v1/status",
    });
    expect(await requestShutdown(opts(ipc, ["gone"]))).toBe("stopped");
  });

  it("no endpoint file or a left-over one is not_running; a malformed one is never", async () => {
    const ipc = pipeIpc(dir);
    expect(await requestShutdown(opts(ipc, ["gone"]))).toBe("not_running");
    ipc.publish(sock, { address: ipc.newPipeName("admin"), token: "b".repeat(40) });
    expect(await requestShutdown(opts(ipc, ["gone"]))).toBe("not_running");
    writeFileSync(join(dir, "admin.endpoint"), "{ nope");
    await expect(requestShutdown(opts(ipc, ["gone"]))).rejects.toMatchObject({
      code: "EPEERAUTH",
    });
  });

  it("a peer that fails the handshake is unreachable, not not_running", async () => {
    const ipc = pipeIpc(dir);
    const address = ipc.newPipeName("admin");
    server = ipc.createServer({ address, token: "a".repeat(40), onConnection() {} });
    await ipc.listen(server, address);
    ipc.publish(sock, { address, token: "c".repeat(40) });
    await expect(requestShutdown(opts(ipc, ["gone"]))).rejects.toMatchObject({
      code: "EPEERAUTH",
    });
  });

  it("status and pair say the pipe could not be verified, not that the core is not running", async () => {
    const ipc = pipeIpc(dir);
    const capture = () => {
      const err: string[] = [];
      return { err, io: { out() {}, err: (t: string) => err.push(t), isTty: true } as never };
    };
    writeFileSync(join(dir, "admin.endpoint"), "{ nope");
    const a = capture();
    expect(await statusCommand(a.io, sock, ipc)).toBe(1);
    expect(a.err.join("")).toContain("pipe could not be verified");
    expect(a.err.join("")).not.toContain("not running");
    const b = capture();
    await pairCommand(b.io, [], sock, ipc);
    expect(b.err.join("")).toContain("pipe could not be verified");
    // Every other code keeps today's text.
    rmSync(join(dir, "admin.endpoint"));
    const c = capture();
    await statusCommand(c.io, sock, ipc);
    expect(c.err).toEqual(["agent-hub status: the core is not running.\n"]);
    const d = capture();
    await pairCommand(d.io, [], sock, ipc);
    expect(d.err).toEqual(["agent-hub pair: the core is not running.\n"]);
  });
});
