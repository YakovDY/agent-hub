import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIpc, type Ipc, isPipeName } from "./ipc.ts";

const TOKEN = "t".repeat(40);
const OTHER = "o".repeat(40);

let dir: string;
const servers: Server[] = [];
const sockets: Socket[] = [];

beforeEach(() => {
  dir = mkdtempSync("/tmp/ipcx-");
});
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) server.close();
  rmSync(dir, { recursive: true, force: true });
});

function dialIn(address: string): string {
  return join(dir, `${createHash("sha256").update(address).digest("hex").slice(0, 12)}.sock`);
}

function pipes(deps: Parameters<typeof createIpc>[0] = {}): Ipc {
  // A Unix temp dir is no Windows path: the access-list tool is a stub that accepts everything.
  const acl = {
    userSid: () => "S-1-5-21-1-2-3-1001",
    apply: () => ({ ok: true }) as const,
    inspect: () => ({ ok: true, protectedDacl: true }) as const,
  };
  return createIpc({ platform: "win32", dial: dialIn, acl, ...deps });
}

interface Served {
  address: string;
  connections: Socket[];
  refused: string[];
}

async function serve(ipc: Ipc, token = TOKEN, onConnection?: (socket: Socket) => void) {
  const address = ipc.newPipeName("host");
  const served: Served = { address, connections: [], refused: [] };
  const server = ipc.createServer({
    address,
    token,
    onConnection: (socket) => {
      served.connections.push(socket);
      sockets.push(socket);
      onConnection?.(socket);
    },
    onRefused: (reason) => served.refused.push(reason),
  });
  servers.push(server);
  await ipc.listen(server, address);
  return served;
}

function ready(ipc: Ipc, address: string, token: string, timeoutMs?: number) {
  return new Promise<{ socket: Socket; error: NodeJS.ErrnoException | null }>((resolve) => {
    const socket: Socket = ipc.connect(
      address,
      token,
      () => resolve({ socket, error: null }),
      timeoutMs,
    );
    sockets.push(socket);
    socket.on("error", (error: NodeJS.ErrnoException) => resolve({ socket, error }));
  });
}

function until(check: () => boolean, ms = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (check()) resolve();
      else if (Date.now() - start > ms) reject(new Error("until timed out"));
      else setTimeout(tick, 5);
    };
    tick();
  });
}

function raw(address: string): Socket {
  const socket = connect({ path: dialIn(address) });
  socket.on("error", () => {});
  socket.resume();
  sockets.push(socket);
  return socket;
}

describe("names", () => {
  it("are random, shaped and recognised", () => {
    const ipc = pipes();
    const a = ipc.newPipeName("admin");
    expect(a).toMatch(/^\\\\\.\\pipe\\agent-hub-admin-[0-9a-f]{64}$/);
    expect(a).not.toBe(ipc.newPipeName("admin"));
    expect(isPipeName(a)).toBe(true);
    expect(isPipeName("\\\\.\\pipe\\other")).toBe(false);
    expect(isPipeName(7)).toBe(false);
  });
});

describe("pipes: handshake", () => {
  it("both hold the token: ready, then bytes flow both ways, also bytes written at once", async () => {
    const ipc = pipes();
    const served = await serve(ipc, TOKEN, (socket) => socket.write("early\n"));
    const got: string[] = [];
    const serverGot: string[] = [];
    const client = new Promise<Socket>((resolve) => {
      const socket: Socket = ipc.connect(served.address, TOKEN, () => {
        socket.on("data", (data) => got.push(data.toString()));
        resolve(socket);
      });
      sockets.push(socket);
    });
    const socket = await client;
    await until(() => served.connections.length === 1);
    served.connections[0]?.on("data", (data) => serverGot.push(data.toString()));
    socket.write("ping\n");
    await until(() => got.join("") === "early\n" && serverGot.join("") === "ping\n");
    served.connections[0]?.write("pong\n");
    await until(() => got.join("") === "early\npong\n");
    expect(served.refused).toEqual([]);
  });

  it("a client with another token fails with EPEERAUTH and the server app sees nothing", async () => {
    const ipc = pipes();
    const served = await serve(ipc);
    const result = await ready(ipc, served.address, OTHER);
    expect(result.error?.code).toBe("EPEERAUTH");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(served.connections).toEqual([]);
  });

  it("a short or empty token: createServer throws, connect fails with EPEERAUTH", async () => {
    const ipc = pipes();
    expect(() =>
      ipc.createServer({ address: ipc.newPipeName("host"), token: "", onConnection() {} }),
    ).toThrow();
    expect(() =>
      ipc.createServer({ address: ipc.newPipeName("host"), token: "short", onConnection() {} }),
    ).toThrow();
    const served = await serve(ipc);
    expect((await ready(ipc, served.address, "")).error?.code).toBe("EPEERAUTH");
    expect((await ready(ipc, served.address, "x".repeat(31))).error?.code).toBe("EPEERAUTH");
    expect((await ready(ipc, "not-a-pipe", TOKEN)).error?.code).toBe("EPEERAUTH");
  });

  it("a raw HTTP client is destroyed, nothing runs, no answer", async () => {
    const ipc = pipes();
    const served = await serve(ipc);
    const socket = raw(served.address);
    const seen: Buffer[] = [];
    socket.on("data", (data) => seen.push(data));
    socket.write("POST /admin/v1/shutdown HTTP/1.1\r\nHost: x\r\n\r\n");
    await until(() => socket.destroyed);
    expect(Buffer.concat(seen).length).toBe(0);
    expect(served.connections).toEqual([]);
    expect(served.refused).toEqual(["extra_bytes"]);
    const lone = raw(served.address);
    lone.write("GET / HTTP/1.1\n");
    await until(() => lone.destroyed);
    expect(served.refused).toEqual(["extra_bytes", "bad_hello"]);
  });

  it("a bad proof, extra bytes and an oversized line are refused, once per reason", async () => {
    const ipc = pipes();
    const served = await serve(ipc);
    const nonce = "A".repeat(43);
    const bad = raw(served.address);
    bad.write(`AHP1 ${nonce}\n`);
    await until(() => bad.bytesRead > 0);
    bad.write(`${"B".repeat(43)}\n`);
    await until(() => bad.destroyed);
    const more = raw(served.address);
    more.write(`AHP1 ${nonce}\nextra`);
    await until(() => more.destroyed);
    const more2 = raw(served.address);
    more2.write(`AHP1 ${nonce}\nextra`);
    await until(() => more2.destroyed);
    const big = raw(served.address);
    big.write("x".repeat(300));
    await until(() => big.destroyed);
    expect(served.refused).toEqual(["bad_proof", "extra_bytes", "overflow"]);
    expect(served.connections).toEqual([]);
  });

  it("a silent client and a dripping client are dropped at the total deadline", async () => {
    const ipc = pipes({ handshakeMs: 150 });
    const served = await serve(ipc);
    const silent = raw(served.address);
    const drip = raw(served.address);
    const timer = setInterval(() => drip.write("A"), 30);
    await until(() => silent.destroyed && drip.destroyed);
    clearInterval(timer);
    expect(served.refused).toEqual(["timeout"]);
    expect(served.connections).toEqual([]);
  });

  it("closing the server does not wait for a connection that never proved the token", async () => {
    const ipc = pipes({ handshakeMs: 60_000 });
    const address = ipc.newPipeName("host");
    const server = ipc.createServer({ address, token: TOKEN, onConnection: () => {} });
    await ipc.listen(server, address);
    const accepted = new Promise((resolve) => server.once("connection", resolve));
    const silent = raw(address);
    await accepted;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await until(() => silent.destroyed);
  });

  it("a flood drops the oldest unauthenticated connection; a right client still gets in", async () => {
    const ipc = pipes({ maxUnauthenticated: 4 });
    const served = await serve(ipc);
    const first = await ready(ipc, served.address, TOKEN);
    expect(first.error).toBeNull();
    await until(() => served.connections.length === 1);
    const idle = Array.from({ length: 6 }, () => raw(served.address));
    await until(() => idle[0]?.destroyed === true && idle[1]?.destroyed === true);
    expect(idle[5]?.destroyed).toBe(false);
    expect(first.socket.destroyed).toBe(false);
    expect(served.refused).toContain("flood");
    const late = await ready(ipc, served.address, TOKEN);
    expect(late.error).toBeNull();
    await until(() => served.connections.length === 2);
  });

  it("a squatter without the token gets only the nonce and then EPEERAUTH; a silent one ETIMEDOUT", async () => {
    const ipc = pipes();
    const address = ipc.newPipeName("host");
    const received: string[] = [];
    const squatter = createServer((socket) => {
      socket.on("data", (data) => received.push(data.toString()));
      socket.write(`AHP1 ${"C".repeat(43)} ${"D".repeat(43)}\n`);
    });
    servers.push(squatter);
    await new Promise<void>((resolve) => squatter.listen({ path: dialIn(address) }, resolve));
    expect((await ready(ipc, address, TOKEN)).error?.code).toBe("EPEERAUTH");
    // The client and the squatter share this event loop: epoll (Linux) can deliver the squatter's
    // read after the client has failed, kqueue (macOS) before it. Wait for the nonce, then give
    // a second chunk (the proof, were it ever sent) a moment to arrive before counting.
    await until(() => received.length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received).toHaveLength(1);
    expect(received[0]).toMatch(/^AHP1 [A-Za-z0-9_-]{43}\n$/);
    const quiet = ipc.newPipeName("host");
    const silent = createServer(() => {});
    servers.push(silent);
    await new Promise<void>((resolve) => silent.listen({ path: dialIn(quiet) }, resolve));
    expect((await ready(ipc, quiet, TOKEN, 100)).error?.code).toBe("ETIMEDOUT");
  });

  it("a relay between two pipe names and a reflected proof are refused", async () => {
    const ipc = pipes();
    const a = await serve(ipc);
    const b = await serve(ipc);
    // A man in the middle on B's name relays the client's bytes to A and A's answers back.
    const clientSide = createServer((client) => {
      const upstream = connect({ path: dialIn(a.address) });
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
      client.pipe(upstream);
      upstream.pipe(client);
    });
    servers.push(clientSide);
    const mitm = ipc.newPipeName("host");
    await new Promise<void>((resolve) => clientSide.listen({ path: dialIn(mitm) }, resolve));
    expect((await ready(ipc, mitm, TOKEN)).error?.code).toBe("EPEERAUTH");
    expect(a.connections).toEqual([]);
    // A reflector sends the client's own line back.
    const mirror = ipc.newPipeName("host");
    const reflect = createServer((socket) => {
      socket.on("data", (data) => socket.write(data));
    });
    servers.push(reflect);
    await new Promise<void>((resolve) => reflect.listen({ path: dialIn(mirror) }, resolve));
    expect((await ready(ipc, mirror, TOKEN)).error?.code).toBe("EPEERAUTH");
    expect(b.connections).toEqual([]);
  });

  it("an http.Server given the socket after the handshake works", async () => {
    const ipc = pipes();
    const address = ipc.newPipeName("admin");
    const { createServer: createHttp } = await import("node:http");
    const http = createHttp((_req, res) => res.end("hi"));
    const server = ipc.createServer({
      address,
      token: TOKEN,
      onConnection: (socket) => http.emit("connection", socket),
    });
    servers.push(server);
    await ipc.listen(server, address);
    const sock = join(dir, "admin.sock");
    ipc.publish(sock, { address, token: TOKEN });
    const body = await new Promise<string>((resolve, reject) => {
      const req = request({ ...ipc.httpOptions(sock), path: "/x" }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve(Buffer.concat(chunks).toString());
        });
      });
      req.on("error", reject);
      req.end();
    });
    expect(body).toBe("hi");
    http.close();
  });
});

describe("pipes: listen, probe, files", () => {
  it("a taken name is EADDRINUSE", async () => {
    const ipc = pipes();
    const served = await serve(ipc);
    const second = ipc.createServer({ address: served.address, token: TOKEN, onConnection() {} });
    servers.push(second);
    await expect(ipc.listen(second, served.address)).rejects.toMatchObject({ code: "EADDRINUSE" });
  });

  it("probe: live only for a peer that proved the token, absent for ENOENT, stale otherwise", async () => {
    const ipc = pipes();
    const served = await serve(ipc);
    expect(await ipc.probe(served.address, TOKEN, 1000)).toBe("live");
    expect(await ipc.probe(served.address, OTHER, 1000)).toBe("stale");
    expect(await ipc.probe(ipc.newPipeName("host"), TOKEN, 1000)).toBe("absent");
    const quiet = ipc.newPipeName("host");
    const silent = createServer(() => {});
    servers.push(silent);
    await new Promise<void>((resolve) => silent.listen({ path: dialIn(quiet) }, resolve));
    expect(await ipc.probe(quiet, TOKEN, 100)).toBe("stale");
  });

  it("never opens or touches anything to look: fileExists, removeStale and cleanup do nothing", async () => {
    const ipc = pipes();
    const served = await serve(ipc);
    expect(ipc.fileExists(served.address)).toBe(false);
    expect(ipc.fileExists(dialIn(served.address))).toBe(false);
    ipc.removeStale(dialIn(served.address));
    ipc.cleanup(dialIn(served.address));
    expect(existsSync(dialIn(served.address))).toBe(true);
    expect(served.refused).toEqual([]);
  });

  it("publish, read and unpublish the endpoint file (0600, only while it names our address)", () => {
    const ipc = pipes();
    const sock = join(dir, "admin.sock");
    expect(ipc.readPublished(sock)).toBeNull();
    const address = ipc.newPipeName("admin");
    ipc.publish(sock, { address, token: TOKEN });
    const file = join(dir, "admin.endpoint");
    expect(ipc.readPublished(sock)).toEqual({ address, token: TOKEN });
    expect(statSync(file).mode & 0o777).toBe(
      process.platform === "win32" ? statSync(file).mode & 0o777 : 0o600,
    );
    const next = ipc.newPipeName("admin");
    ipc.publish(sock, { address: next, token: TOKEN });
    ipc.unpublish(sock, address);
    expect(existsSync(file)).toBe(true);
    ipc.unpublish(sock, next);
    expect(existsSync(file)).toBe(false);
  });

  it("a malformed endpoint file is EPEERAUTH; no file or a left-over one is ENOENT", async () => {
    const ipc = pipes();
    const sock = join(dir, "admin.sock");
    const file = join(dir, "admin.endpoint");
    for (const text of [
      "",
      "{",
      "[]",
      '{"v":2}',
      JSON.stringify({ v: 1, address: "x", token: TOKEN }),
      JSON.stringify({ v: 1, address: ipc.newPipeName("admin"), token: "short" }),
    ]) {
      writeFileSync(file, text);
      expect(() => ipc.readPublished(sock), text).toThrowError(
        expect.objectContaining({ code: "EPEERAUTH" }),
      );
    }
    const status = (): Promise<string> =>
      new Promise((resolve) => {
        const req = request({ ...ipc.httpOptions(sock), path: "/" }, () => resolve("answered"));
        req.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "error"));
        req.end();
      });
    expect(await status()).toBe("EPEERAUTH");
    rmSync(file);
    expect(await status()).toBe("ENOENT");
    writeFileSync(file, JSON.stringify({ v: 1, address: ipc.newPipeName("admin"), token: TOKEN }));
    expect(await status()).toBe("ENOENT");
    expect(readFileSync(file, "utf8")).toContain("address");
  });
});

describe("pipes: errors carry only a code", () => {
  it("an ENOENT connect error and an EADDRINUSE listen error hold no pipe name", async () => {
    const ipc = pipes();
    const missing = ipc.newPipeName("host");
    const failed = await ready(ipc, missing, TOKEN);
    expect(failed.error?.code).toBe("ENOENT");
    const served = await serve(ipc);
    const second = ipc.createServer({ address: served.address, token: TOKEN, onConnection() {} });
    servers.push(second);
    const taken = (await ipc.listen(second, served.address).catch((e: unknown) => e)) as Error;
    for (const error of [failed.error as Error, taken]) {
      const text = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
      expect(text).not.toContain(missing);
      expect(text).not.toContain(served.address);
      expect(text).not.toContain(dir);
      expect(text).not.toContain("agent-hub-host-");
      expect(error.message).toBe((error as NodeJS.ErrnoException).code);
    }
  });
});

describe("posix", () => {
  it("a chmod failure after listen removes the socket file and rethrows", async () => {
    const ipc = createIpc({
      platform: "linux",
      chmodSync: () => {
        throw new Error("chmod failed");
      },
    });
    const path = join(dir, "c.sock");
    const server = ipc.createServer({ address: path, token: "", onConnection() {} });
    servers.push(server);
    await expect(ipc.listen(server, path)).rejects.toThrow("chmod failed");
    expect(existsSync(path)).toBe(false);
  });

  function posix(): Ipc {
    return createIpc({ platform: "linux" });
  }

  it("is plain: no token on the transport, the file is 0600, no endpoint file", async () => {
    const ipc = posix();
    expect(ipc.pipes).toBe(false);
    const path = join(dir, "h.sock");
    const connections: Socket[] = [];
    const server = ipc.createServer({
      address: path,
      token: "",
      onConnection: (s) => connections.push(s),
    });
    servers.push(server);
    await ipc.listen(server, path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(ipc.fileExists(path)).toBe(true);
    const ok = await new Promise<boolean>((resolve) => {
      const socket = ipc.connect(path, "", () => resolve(true));
      sockets.push(socket);
      socket.on("error", () => resolve(false));
    });
    expect(ok).toBe(true);
    expect(await ipc.probe(path, "")).toBe("live");
    expect(ipc.httpOptions(path)).toEqual({ socketPath: path });
    ipc.publish(path, { address: "a", token: "b" });
    expect(ipc.readPublished(path)).toBeNull();
    expect(readdirNames()).not.toContain("admin.endpoint");
    expect(ipc.newPipeName("host")).toMatch(/^\\\\\.\\pipe\\/);
  });

  it("probe: absent without a file, stale for a dead socket file; cleanup removes only sockets", async () => {
    const ipc = posix();
    expect(await ipc.probe(join(dir, "none.sock"), "")).toBe("absent");
    const plain = join(dir, "plain.sock");
    writeFileSync(plain, "x");
    expect(await ipc.probe(plain, "")).toBe("stale");
    ipc.cleanup(plain);
    expect(existsSync(plain)).toBe(true);
    ipc.removeStale(plain);
    expect(existsSync(plain)).toBe(false);
    ipc.cleanup(join(dir, "missing.sock"));
    mkdirSync(join(dir, "d.sock"));
    ipc.cleanup(join(dir, "d.sock"));
    expect(existsSync(join(dir, "d.sock"))).toBe(true);
  });

  it("a connect that hangs counts as live when a timeout is given", async () => {
    const ipc = posix();
    const path = join(dir, "b.sock");
    const server = createServer(() => {});
    servers.push(server);
    await new Promise<void>((resolve) => server.listen({ path, backlog: 0 }, resolve));
    expect(await ipc.probe(path, "", 500)).toBe("live");
  });
});

function readdirNames(): string[] {
  return readdirSync(dir);
}
