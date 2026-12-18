/**
 * FB-82 X8: where the admin app listens. On pipes (a win32 `Ipc` over Unix sockets here) every
 * registered admin route, `shutdown` included, does nothing for a client that did not prove the
 * token and works for one that did; on POSIX the socket is 0600 and no `admin.endpoint` appears.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { createIpc } from "@agent-hub/platform/ipc";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pipeDial, pipeIpc } from "../../../../test-support/pipe-ipc.ts";
import { buildAdmin } from "../../src/api/admin.ts";
import { listenAdmin } from "../../src/api/admin-listen.ts";
import { createTestApi, META, type TestApi } from "../support/api.ts";

const ROUTES: Array<{ method: "GET" | "POST"; path: string; body?: string }> = [
  { method: "POST", path: "/admin/v1/pairing-codes" },
  { method: "GET", path: "/admin/v1/status" },
  { method: "GET", path: "/admin/v1/census" },
  { method: "GET", path: "/admin/v1/providers" },
  { method: "POST", path: "/admin/v1/debug/clock-jump", body: '{"ms":1000}' },
  { method: "POST", path: "/admin/v1/shutdown" },
];

describe("listenAdmin", () => {
  let api: TestApi;
  let admin: FastifyInstance;
  let dir: string;
  const calls = { shutdown: 0, jump: 0, census: 0, providers: 0 };
  const sockets: Socket[] = [];

  beforeEach(async () => {
    calls.shutdown = calls.jump = calls.census = calls.providers = 0;
    dir = mkdtempSync("/tmp/ah-adm-");
    api = await createTestApi();
    admin = buildAdmin({
      meta: () => META,
      log: api.log,
      db: api.db,
      auth: api.auth,
      apiPort: api.port,
      hookPort: () => 48978,
      pid: 4242,
      startedAt: "2026-12-01T10:00:00.000Z",
      dev: true,
      onClockJump: () => {
        calls.jump += 1;
      },
      census: async () => {
        calls.census += 1;
        return { providers: [] } as never;
      },
      providers: () => {
        calls.providers += 1;
        return { providers: [] };
      },
      shutdown: {
        ready: () => true,
        run: () => {
          calls.shutdown += 1;
        },
      },
    });
  });
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    await admin.close().catch(() => undefined);
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function call(
    ipc: ReturnType<typeof pipeIpc>,
    sock: string,
    route: (typeof ROUTES)[number],
  ): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          ...ipc.httpOptions(sock),
          method: route.method,
          path: route.path,
          headers: route.body ? { "content-type": "application/json" } : {},
        },
        (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode ?? 0));
        },
      );
      req.on("error", reject);
      req.end(route.body);
    });
  }

  it("pipes: every registered route is behind the handshake", async () => {
    const ipc = pipeIpc(dir);
    const sock = join(dir, "admin.sock");
    const refused: string[] = [];
    const listener = await listenAdmin(admin, sock, { ipc, onRefused: (r) => refused.push(r) });
    const routes = admin.printRoutes({ commonPrefix: false });
    for (const route of ROUTES) expect(routes, route.path).toContain(route.path.split("/").pop());

    const published = ipc.readPublished(sock);
    expect(published).not.toBeNull();
    const dialled = pipeDial(dir)((published as { address: string }).address);
    expect(existsSync(sock)).toBe(false);
    for (const route of ROUTES) {
      // A raw client says the request without any handshake.
      const raw = connect({ path: dialled });
      sockets.push(raw);
      const seen: Buffer[] = [];
      raw.on("data", (data) => seen.push(data));
      raw.on("error", () => {});
      raw.write(
        `${route.method} ${route.path} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${route.body?.length ?? 0}\r\n\r\n${route.body ?? ""}`,
      );
      await new Promise<void>((resolve) => raw.once("close", () => resolve()));
      expect(Buffer.concat(seen).length, route.path).toBe(0);
    }
    expect(calls).toEqual({ shutdown: 0, jump: 0, census: 0, providers: 0 });
    expect(api.auth.sockets.count()).toBe(0);

    // The same routes work for a client that proved the token.
    for (const route of ROUTES) {
      expect(await call(ipc, sock, route), route.path).toBeLessThan(300);
    }
    expect(calls).toEqual({ shutdown: 1, jump: 1, census: 1, providers: 1 });
    expect(refused.length).toBeGreaterThan(0);

    const file = join(dir, "admin.endpoint");
    expect(existsSync(file)).toBe(true);
    await listener.close();
    listener.removeFile();
    expect(existsSync(file)).toBe(false);
  });

  it("pipes: a left-over endpoint file is only removed while it names our pipe", async () => {
    const ipc = pipeIpc(dir);
    const sock = join(dir, "admin.sock");
    const first = await listenAdmin(admin, sock, { ipc });
    const address = (ipc.readPublished(sock) as { address: string }).address;
    ipc.publish(sock, { address: ipc.newPipeName("admin"), token: "z".repeat(40) });
    await first.close();
    first.removeFile();
    expect(ipc.readPublished(sock)?.address).not.toBe(address);
    expect(existsSync(join(dir, "admin.endpoint"))).toBe(true);
  });

  it("POSIX: the socket is 0600, a stale file is replaced and no admin.endpoint appears", async () => {
    const ipc = createIpc({ platform: "linux" });
    const sock = join(dir, "admin.sock");
    const listener = await listenAdmin(admin, sock, { ipc });
    expect(statSync(sock).isSocket()).toBe(true);
    expect(statSync(sock).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["admin.sock"]);
    expect(await call(ipc as never, sock, { method: "GET", path: "/admin/v1/status" })).toBe(200);
    await listener.close();
    listener.removeFile();
    expect(existsSync(sock)).toBe(false);
  });
});
