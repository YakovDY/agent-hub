/**
 * FB-116 (AD-127, AD-128): `GET /api/v1/links` and the road `/api/v1/via/:coreId/*`. The target
 * is a second real core where its own answers matter, else a stub that shows what arrived.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  CloseCodes,
  CommandNames,
  GATEWAY_TOKEN_HEADER,
  LinkedComputers,
  PairResponse,
  Snapshot,
} from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { roadOf } from "../../src/api/gateway/road.ts";
import { createTestApi, pairedDevice, type TestApi, type TestApiOptions } from "../support/api.ts";
import { DeviceClient, fetchHttp, newCommandId } from "../support/device-client.ts";
import { signedIn } from "../support/ws.ts";

const GATE = "core_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const FAR = "core_01BX5ZZKBKACTAV9WEVGEMMVRZ";
const STUB = "core_01CX5ZZKBKACTAV9WEVGEMMVRZ";
const DEAD = "core_01DX5ZZKBKACTAV9WEVGEMMVRZ";
const NOBODY = "core_01EX5ZZKBKACTAV9WEVGEMMVRZ";
const MB = 1024 * 1024;

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

interface Stub {
  server: Server;
  origin: string;
  seen: Array<{ url: string; method: string; headers: IncomingHttpHeaders }>;
  handle: Handler;
}

async function stubHub(): Promise<Stub> {
  const stub = {
    seen: [],
    handle: (_q: IncomingMessage, r: ServerResponse) => r.end("{}"),
  } as unknown as Stub;
  stub.server = createServer((request, response) => {
    const { url = "", method = "", headers } = request;
    stub.seen.push({ url, method, headers });
    stub.handle(request, response);
  });
  await new Promise<void>((done) => stub.server.listen(0, "127.0.0.1", done));
  stub.origin = `http://127.0.0.1:${(stub.server.address() as { port: number }).port}`;
  return stub;
}

interface Linked {
  coreId: string;
  label: string;
  origin: string;
}

function port(ownCoreId: string, linked: Linked[]) {
  const listeners = new Set<(coreId: string) => void>();
  return {
    ownCoreId,
    links: () => linked.map((item) => ({ ...item, link: "online" as const })),
    onUnlinked(listener: (coreId: string) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    remove(coreId: string) {
      const at = linked.findIndex((item) => item.coreId === coreId);
      if (at >= 0) linked.splice(at, 1);
      for (const listener of listeners) listener(coreId);
    },
  };
}

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  code: string | undefined;
  details: Record<string, unknown> | undefined;
}

function answerOf(response: IncomingMessage, text: string): Answer {
  let error: { code?: string; details?: Record<string, unknown> } | undefined;
  try {
    error = JSON.parse(text).error;
  } catch {
    error = undefined;
  }
  return {
    status: response.statusCode ?? 0,
    headers: response.headers,
    text,
    code: error?.code,
    details: error?.details,
  };
}

/** A raw request, so that any header and any path can be sent as written. */
function send(
  api: TestApi,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
  body?: string | Buffer,
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: "127.0.0.1",
        port: api.port(),
        path,
        method,
        headers: { host: api.host, ...headers },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          text += chunk;
        });
        response.on("end", () => resolve(answerOf(response, text)));
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

const via = (coreId: string, path: string) => `/api/v1/via/${coreId}${path}`;
const gate = (token: string) => ({ [GATEWAY_TOKEN_HEADER]: token });

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("not in time");
    await new Promise((done) => setTimeout(done, 10));
  }
}

async function coreDevice(api: TestApi): Promise<DeviceClient> {
  const client = await DeviceClient.create(fetchHttp(`http://${api.host}`));
  const { code } = api.auth.createPairingCode(api.port());
  const response = await client.http({
    method: "POST",
    url: "/api/v1/pair",
    body: { code, name: "Other hub", publicKey: client.publicKey, role: "core" },
  });
  client.deviceId = PairResponse.parse(response.body).device.deviceId;
  await client.signIn();
  return client;
}

interface Socket {
  ws: WebSocket;
  frames: string[];
  opened: Promise<boolean>;
  closed: Promise<{ code: number; reason: string }>;
}

function socketTo(api: TestApi, path: string, headers: Record<string, string>): Socket {
  const ws = new WebSocket(`ws://${api.host}${path}`, { headers } as unknown as string[]);
  const frames: string[] = [];
  ws.addEventListener("message", (event) => frames.push(String(event.data)));
  const opened = new Promise<boolean>((resolve) => {
    ws.addEventListener("open", () => resolve(true));
    ws.addEventListener("error", () => resolve(false));
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.addEventListener("close", ({ code, reason }) => resolve({ code, reason })),
  );
  return { ws, frames, opened, closed };
}

describe("the road (FB-116)", () => {
  let gateway: TestApi;
  let far: TestApi;
  let stub: Stub;
  let links: ReturnType<typeof port>;
  /** The caller's token for the gateway, a person's device. */
  let person: DeviceClient;
  /** The caller's token for the far core. */
  let there: DeviceClient;
  const extra: TestApi[] = [];

  async function start(options: TestApiOptions = {}) {
    far = await createTestApi({ listen: true });
    stub = await stubHub();
    links = port(GATE, [
      { coreId: FAR, label: "PC", origin: `http://${far.host}` },
      { coreId: STUB, label: "Stub", origin: stub.origin },
      { coreId: DEAD, label: "Off", origin: "http://127.0.0.1:1" },
    ]);
    gateway = await createTestApi({ listen: true, gateway: links, ...options });
    person = await signedIn(gateway);
    there = await signedIn(far);
  }

  const restart = async (options: TestApiOptions) => {
    await stop();
    await start(options);
  };

  async function stop() {
    await gateway.close();
    await far.close();
    for (const api of extra.splice(0)) await api.close();
    stub.server.closeAllConnections();
    stub.server.close();
  }

  beforeEach(() => start());
  afterEach(() => stop());

  const gateToken = () => person.token ?? "";
  const bearer = () => ({ authorization: `Bearer ${there.token}` });
  const get = (coreId: string, path: string, headers: Record<string, string> = {}) =>
    send(gateway, via(coreId, path), { ...gate(gateToken()), ...headers });

  const grant = async (device: DeviceClient, rights: string[]) => {
    const sent = await person.command(CommandNames.devicesSetRights, {
      commandId: newCommandId(),
      deviceId: device.deviceId,
      rights,
    });
    expect(sent.status).toBe(200);
  };

  /** A stub answer that stays open after its first bytes. */
  const endless = () => {
    const state = { cut: false };
    stub.handle = (_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.write("first");
      response.once("close", () => {
        state.cut = true;
      });
    };
    return state;
  };

  /** Starts a request and resolves once the first bytes are there. */
  const stream = (token: string) =>
    new Promise<{ ended: Promise<"cut" | "whole">; request: ReturnType<typeof httpRequest> }>(
      (resolve, reject) => {
        const request = httpRequest(
          {
            host: "127.0.0.1",
            port: gateway.port(),
            path: via(STUB, "/api/v1/slow"),
            headers: gate(token),
          },
          (response) => {
            const ended = new Promise<"cut" | "whole">((done) => {
              response.on("error", () => done("cut"));
              response.on("close", () => done(response.complete ? "whole" : "cut"));
            });
            response.once("data", () => resolve({ ended, request }));
          },
        );
        request.on("error", reject);
        request.end();
      },
    );

  it("lists the linked computers without an address", async () => {
    const answer = await send(gateway, "/api/v1/links", { authorization: `Bearer ${gateToken()}` });
    expect(LinkedComputers.parse(JSON.parse(answer.text)).items).toEqual([
      { coreId: FAR, label: "PC", link: "online" },
      { coreId: STUB, label: "Stub", link: "online" },
      { coreId: DEAD, label: "Off", link: "online" },
    ]);
    expect(answer.text).not.toContain("127.0.0.1");
  });

  it("carries a request to the far core, which signs its own callers in", async () => {
    const snapshot = await get(FAR, "/api/v1/snapshot", bearer());
    expect(snapshot.status).toBe(200);
    Snapshot.parse(JSON.parse(snapshot.text));
    // No far token: the far core's own 401, not the gateway's.
    const refused = await get(FAR, "/api/v1/snapshot");
    expect([refused.status, refused.code, refused.details]).toEqual([
      401,
      "unauthenticated",
      undefined,
    ]);
    // Sign-in end to end, through the road only.
    const challenge = await send(
      gateway,
      via(FAR, "/api/v1/auth/challenge"),
      { ...gate(gateToken()), "content-type": "application/json" },
      "POST",
      JSON.stringify({ deviceId: there.deviceId }),
    );
    expect(challenge.status).toBe(200);
    const command = await send(
      gateway,
      via(FAR, "/api/v1/commands/sessions.markSeen"),
      { ...gate(gateToken()), ...bearer(), "content-type": "application/json" },
      "POST",
      "{}",
    );
    expect([command.status, command.code]).toEqual([400, "bad_request"]);
  });

  it("refuses without a gate token, and says it is the gateway", async () => {
    const own = { at: "gateway", coreId: GATE };
    for (const [headers, code] of [
      [bearer(), "unauthenticated"],
      // A token of the gateway in `authorization` is not the gate's.
      [{ authorization: `Bearer ${gateToken()}` }, "unauthenticated"],
      [gate("nonsense"), "unauthenticated"],
    ] as const) {
      const answer = await send(gateway, via(STUB, "/api/v1/snapshot"), headers);
      expect([answer.status, answer.code, answer.details]).toEqual([401, code, own]);
    }
    const post = await send(gateway, via(STUB, "/api/v1/uploads"), {}, "POST", "x");
    expect(post.status).toBe(401);
    expect(stub.seen).toEqual([]);

    const token = gateToken();
    gateway.db.prepare("DELETE FROM devices").run();
    const gone = await send(gateway, via(STUB, "/api/v1/snapshot"), gate(token));
    expect([gone.status, gone.code]).toEqual([401, "device_unknown"]);
  });

  it("says when the gate token has run out", async () => {
    await restart({ tokenTtlMs: 300 });
    await new Promise((done) => setTimeout(done, 350));
    const answer = await get(STUB, "/api/v1/snapshot");
    expect([answer.status, answer.code]).toEqual([401, "token_expired"]);
  });

  it("asks a core device for the right `gateway`, on every request", async () => {
    const core = await coreDevice(gateway);
    const links_ = () => send(gateway, "/api/v1/links", { authorization: `Bearer ${core.token}` });
    const road = () => send(gateway, via(STUB, "/api/v1/x"), gate(core.token ?? ""));
    for (const call of [links_, road]) {
      const answer = await call();
      expect([answer.status, answer.code]).toEqual([403, "right_missing"]);
    }
    expect(stub.seen).toEqual([]);
    await grant(core, ["projects"]);
    expect((await road()).status).toBe(403);
    await grant(core, ["gateway"]);
    expect([(await links_()).status, (await road()).status]).toEqual([200, 200]);
    await grant(core, []);
    expect([(await links_()).status, (await road()).status]).toEqual([403, 403]);
  });

  it("goes only to a linked computer, never to this one, and only under /api/", async () => {
    const unknown = await get(NOBODY, "/api/v1/snapshot");
    expect([unknown.status, unknown.code]).toEqual([404, "gateway_computer_unknown"]);
    for (const path of [
      via(GATE, "/api/v1/snapshot"),
      via(STUB, "/admin/v1/status"),
      via(STUB, "/api/../admin/v1/status"),
      via(STUB, "/api/%2e%2e/admin"),
      via(STUB, "/api/v1/%2E%2E%2Fadmin"),
      via(STUB, "/api/v1%2f..%2fadmin"),
      via(STUB, "/api/v1/a%5c..%5cb"),
      via(STUB, "/api/v1\\..\\admin"),
      via(STUB, "//evil.example/api/v1"),
      via(STUB, "/api//evil.example"),
      via(STUB, "/http://evil.example/api/v1"),
      via(STUB, "/api/v1/%00"),
      via(STUB, "/api/v1/%zz"),
      via(STUB, via(STUB, "/api/v1/snapshot")),
      via(STUB, via(GATE, "/api/v1/snapshot")),
    ]) {
      const answer = await send(gateway, path, gate(gateToken()));
      expect([path, answer.status >= 400 && answer.status < 500]).toEqual([path, true]);
    }
    expect(stub.seen).toEqual([]);
    // A colon, a query with slashes and dots: all the far computer's business, as sent.
    const path = "/api/v1/sessions/p.codex%3As1/file?path=..%2F..%2Fa&x=//y";
    expect((await get(STUB, path)).status).toBe(200);
    expect(stub.seen.map((one) => one.url)).toEqual([path]);
  });

  it("reads a road of at most three steps, none twice", () => {
    const ids = [FAR, STUB, DEAD, NOBODY];
    const road = (steps: string[]) =>
      `${steps.map((id) => `/api/v1/via/${id}`).join("")}/api/v1/snapshot`;
    expect(roadOf(road(ids.slice(0, 3)), GATE)?.steps).toEqual(ids.slice(0, 3));
    expect(roadOf(road(ids), GATE)).toBeNull();
    expect(roadOf(road([FAR, STUB, FAR]), GATE)).toBeNull();
    expect(roadOf(road([FAR, GATE]), GATE)).toBeNull();
    expect(roadOf("http://evil.example/api/v1/via/x/api/y", GATE)).toBeNull();
    expect(roadOf(`/api/v1/via/${FAR}`, GATE)).toBeNull();
  });

  it("goes through two gateways, each taking its own token and passing only the rest", async () => {
    const middle = port(FAR, [{ coreId: STUB, label: "Stub", origin: stub.origin }]);
    const second = await createTestApi({ listen: true, gateway: middle });
    extra.push(second);
    links.remove(FAR);
    const first = port(GATE, [{ coreId: FAR, label: "B", origin: `http://${second.host}` }]);
    const front = await createTestApi({ listen: true, gateway: first });
    extra.push(front);
    const atFront = await signedIn(front);
    const atSecond = await signedIn(second);
    const answer = await send(front, via(FAR, via(STUB, "/api/v1/x")), {
      ...gate(`${atFront.token}, ${atSecond.token}, left-over`),
      authorization: "Bearer far",
    });
    expect(answer.status).toBe(200);
    expect(stub.seen.at(-1)?.headers.authorization).toBe("Bearer far");
    expect(stub.seen.at(-1)?.headers[GATEWAY_TOKEN_HEADER]).toBeUndefined();
    const one = await send(front, via(FAR, via(STUB, "/api/v1/x")), gate(atFront.token ?? ""));
    expect([one.status, one.details]).toEqual([401, { at: "gateway", coreId: FAR }]);
  });

  it("drops what is about the caller and the connection, both ways", async () => {
    stub.handle = (_request, response) => {
      response.writeHead(201, {
        "set-cookie": "a=b",
        connection: "x-private",
        "x-private": "1",
        "x-kept": "2",
        "content-security-policy": "sandbox",
      });
      response.end("{}");
    };
    const origin = `http://${gateway.host}`;
    const answer = await get(STUB, "/api/v1/x", {
      authorization: "Bearer far",
      origin,
      referer: `${origin}/page`,
      cookie: "c=d",
      forwarded: "for=1.2.3.4",
      "x-forwarded-for": "1.2.3.4",
      "x-forwarded-proto": "https",
      "tailscale-user-login": "someone",
      "proxy-authorization": "Basic x",
      te: "trailers",
      connection: "keep-alive, x-hop",
      "x-hop": "1",
      "x-agent-hub-kept": "yes",
    });
    expect(answer.status).toBe(201);
    const sent = stub.seen.at(-1)?.headers ?? {};
    expect(Object.keys(sent).sort()).toEqual(
      ["authorization", "connection", "host", "x-agent-hub-kept"].sort(),
    );
    expect([sent.host, sent.authorization]).toEqual([new URL(stub.origin).host, "Bearer far"]);
    expect(sent.connection).toBe("close");
    expect(answer.headers["set-cookie"]).toBeUndefined();
    expect(answer.headers["x-private"]).toBeUndefined();
    expect(answer.headers["x-kept"]).toBe("2");
    expect(answer.headers["content-security-policy"]).toBe("sandbox");
  });

  it("does not weaken its own host guard", async () => {
    const wrong = await get(STUB, "/api/v1/x", { origin: "https://evil.example" });
    expect([wrong.status, wrong.code]).toEqual([421, "host_not_allowed"]);
    expect(stub.seen).toEqual([]);
  });

  it("never follows a redirect", async () => {
    stub.handle = (_request, response) =>
      response.writeHead(302, { location: "http://evil.example/" }).end();
    const answer = await get(STUB, "/api/v1/x");
    expect([answer.status, answer.code]).toEqual([502, "gateway_redirect"]);
    expect(answer.headers.location).toBeUndefined();
    const socket = socketTo(gateway, via(STUB, "/api/v1/events"), gate(gateToken()));
    expect(await socket.opened).toBe(false);
  });

  it("says when the computer behind is gone or silent", async () => {
    const dead = await get(DEAD, "/api/v1/x");
    expect([dead.status, dead.code]).toEqual([502, "gateway_unreachable"]);
    await restart({ gatewayLimits: { answerTimeoutMs: 100 } });
    stub.handle = () => {};
    const silent = await get(STUB, "/api/v1/x");
    expect([silent.status, silent.code]).toEqual([504, "gateway_timeout"]);
    const post = await send(gateway, via(STUB, "/api/v1/x"), gate(gateToken()), "POST", "body");
    expect([post.status, post.code]).toEqual([504, "gateway_timeout"]);
  });

  it("holds one limit on a body, declared or not", async () => {
    await restart({ gatewayLimits: { maxBodyBytes: 100 * 1024 } });
    stub.handle = (request, response) => {
      let size = 0;
      request.on("data", (chunk) => {
        size += chunk.length;
      });
      request.on("end", () => response.end(JSON.stringify({ size })));
    };
    const path = via(STUB, "/api/v1/uploads");
    // Above the core's own 64 KiB, below the road's.
    const fits = await send(gateway, path, gate(gateToken()), "POST", Buffer.alloc(90 * 1024));
    expect(JSON.parse(fits.text)).toEqual({ size: 90 * 1024 });
    const over = await send(gateway, path, gate(gateToken()), "POST", Buffer.alloc(101 * 1024));
    expect([over.status, over.code]).toEqual([413, "gateway_too_large"]);
    const chunked = await send(
      gateway,
      path,
      { ...gate(gateToken()), "transfer-encoding": "chunked" },
      "POST",
      Buffer.alloc(200 * 1024),
    );
    expect([chunked.status, chunked.code]).toEqual([413, "gateway_too_large"]);
  });

  it("streams a large upload with backpressure, byte for byte", async () => {
    const block = randomBytes(MB);
    const blocks = 150;
    let go = () => {};
    stub.handle = (request, response) => {
      const hash = createHash("sha256");
      let size = 0;
      go = () => {
        request.on("data", (chunk) => {
          hash.update(chunk);
          size += chunk.length;
        });
        request.on("end", () => response.end(JSON.stringify({ size, sha: hash.digest("hex") })));
      };
    };
    const request = httpRequest({
      host: "127.0.0.1",
      port: gateway.port(),
      path: via(STUB, "/api/v1/uploads"),
      method: "POST",
      headers: { ...gate(gateToken()), "content-length": String(blocks * MB) },
    });
    const answer = new Promise<string>((resolve, reject) => {
      request.on("error", reject);
      request.on("response", (response) => {
        let text = "";
        response.on("data", (chunk) => {
          text += chunk;
        });
        response.on("end", () => resolve(text));
      });
    });
    const expected = createHash("sha256");
    let written = 0;
    const write = () => {
      while (written < blocks) {
        expected.update(block);
        written += 1;
        if (!request.write(block)) return void request.once("drain", write);
      }
      request.end();
    };
    write();
    // The target reads nothing: only the buffers on the way fill, then the sender stands.
    await new Promise((done) => setTimeout(done, 500));
    expect(written).toBeLessThan(40);
    go();
    expect(JSON.parse(await answer)).toEqual({ size: blocks * MB, sha: expected.digest("hex") });
  }, 30_000);

  it("ends the far request when the caller leaves", async () => {
    const state = endless();
    const { request } = await stream(gateToken());
    request.destroy();
    await until(() => state.cut);
  });

  it("cuts the caller's answer when the computer behind breaks off", async () => {
    endless();
    const { ended } = await stream(gateToken());
    stub.server.closeAllConnections();
    expect(await ended).toBe("cut");
  });

  it.each(["revoked", "right taken", "unlinked"])("cuts an open request: %s", async (how) => {
    const state = endless();
    const core = await coreDevice(gateway);
    await grant(core, ["gateway"]);
    const { ended } = await stream(core.token ?? "");
    if (how === "revoked") gateway.auth.revokeDevice(core.deviceId ?? "");
    else if (how === "right taken") await grant(core, []);
    else links.remove(STUB);
    expect(await ended).toBe("cut");
    await until(() => state.cut);
    expect(gateway.auth.relays.count()).toBe(0);
  });

  it("limits what one device holds open", async () => {
    await restart({ gatewayLimits: { maxOpenRequests: 1, maxOpenSockets: 1 } });
    endless();
    const open = await stream(gateToken());
    const second = await get(STUB, "/api/v1/x");
    expect([second.status, second.code]).toEqual([429, "gateway_busy"]);
    const other = await signedIn(gateway, "Another");
    stub.handle = (_request, response) => response.end("{}");
    expect((await send(gateway, via(STUB, "/api/v1/x"), gate(other.token ?? ""))).status).toBe(200);
    open.request.destroy();
    await until(() => gateway.auth.relays.count() === 0);
    expect((await get(STUB, "/api/v1/x")).status).toBe(200);

    const events = () => socketTo(gateway, via(FAR, "/api/v1/events"), gate(gateToken()));
    const one = events();
    expect(await one.opened).toBe(true);
    expect(await events().opened).toBe(false);
    one.ws.close();
    await until(() => gateway.auth.relays.count() === 0);
    const again = events();
    expect(await again.opened).toBe(true);
    again.ws.close();
  });

  const events = async (token = gateToken()) => {
    const socket = socketTo(gateway, via(FAR, "/api/v1/events"), gate(token));
    expect(await socket.opened).toBe(true);
    socket.ws.send(JSON.stringify({ op: "auth", token: there.token }));
    await until(() => socket.frames.length > 0);
    expect(JSON.parse(socket.frames[0] ?? "").op).toBe("ready");
    return socket;
  };

  it("carries the event socket, its frames and the far core's close", async () => {
    const socket = await events();
    socket.ws.send(JSON.stringify({ op: "ping" }));
    await until(() => socket.frames.some((frame) => frame.includes("pong")));
    far.auth.revokeDevice(there.deviceId ?? "");
    expect(await socket.closed).toEqual({ code: CloseCodes.revoked, reason: "device revoked" });
    await until(() => gateway.auth.relays.count() === 0);
  });

  it("passes the caller's close to the far core", async () => {
    const socket = await events();
    expect(far.auth.sockets.count()).toBe(1);
    socket.ws.close(4000, "bye");
    await until(() => far.auth.sockets.count() === 0 && gateway.auth.relays.count() === 0);
  });

  it.each([
    ["revoked", CloseCodes.revoked, "gateway: device revoked"],
    ["right taken", CloseCodes.revoked, "gateway: right taken back"],
    ["unlinked", 1001, "gateway: computer unlinked"],
    ["stopping", 1001, "gateway: core stopping"],
  ] as const)("closes an open socket at once: %s", async (how, code, reason) => {
    const core = await coreDevice(gateway);
    await grant(core, ["gateway"]);
    const socket = await events(core.token ?? "");
    if (how === "revoked") gateway.auth.revokeDevice(core.deviceId ?? "");
    else if (how === "right taken") await grant(core, []);
    else if (how === "unlinked") links.remove(FAR);
    else gateway.auth.relays.closeAll(1001, "core stopping");
    expect(await socket.closed).toEqual({ code, reason });
    await until(() => far.auth.sockets.count() === 0);
  });

  it("closes a socket when the gate token runs out", async () => {
    await restart({ tokenTtlMs: 1000 });
    there = await signedIn(far);
    const socket = await events();
    expect((await socket.closed).code).toBe(CloseCodes.unauthenticated);
  });

  it("refuses a socket as it refuses a request, and passes the far refusal on", async () => {
    const bare = socketTo(gateway, via(FAR, "/api/v1/events"), {});
    expect(await bare.opened).toBe(false);
    const dead = socketTo(gateway, via(DEAD, "/api/v1/events"), gate(gateToken()));
    expect(await dead.opened).toBe(false);
    const upgrade = (path: string, headers: Record<string, string>) =>
      send(gateway, path, {
        ...headers,
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": randomBytes(16).toString("base64"),
      });
    const events_ = via(FAR, "/api/v1/events");
    expect((await upgrade(events_, {})).code).toBe("unauthenticated");
    expect((await upgrade(via(DEAD, "/api/v1/events"), gate(gateToken()))).code).toBe(
      "gateway_unreachable",
    );
    // The far core's own guard answers: its status and body come through.
    links.remove(FAR);
    const stubbed = via(STUB, "/api/v1/events");
    stub.server.on("upgrade", (_request, socket) => {
      socket.end("HTTP/1.1 418 No\r\ncontent-length: 3\r\n\r\nfar");
    });
    const refused = await upgrade(stubbed, gate(gateToken()));
    expect([refused.status, refused.text]).toEqual([418, "far"]);
    expect(gateway.auth.relays.count()).toBe(0);
  });

  it("bounds a frame from the computer behind", async () => {
    await restart({ gatewayLimits: { maxFrameBytes: 16 } });
    const socket = socketTo(gateway, via(FAR, "/api/v1/events"), gate(gateToken()));
    expect(await socket.opened).toBe(true);
    socket.ws.send(JSON.stringify({ op: "auth", token: there.token }));
    expect(await socket.closed).toEqual({ code: 1009, reason: "gateway: frame too large" });
  });

  it("logs ids, codes and times only", async () => {
    await get(FAR, "/api/v1/snapshot", bearer());
    await get(DEAD, "/api/v1/x?path=secret-name", bearer());
    const socket = await events();
    socket.ws.close();
    await until(() => gateway.auth.relays.count() === 0);
    const log = gateway.logLines.join("\n");
    expect(log).toContain("gateway_socket_closed");
    expect(log).toContain("gateway_failed");
    for (const secret of [there.token, person.token, "secret-name", "127.0.0.1", "PC"]) {
      expect(log).not.toContain(secret);
    }
  });

  it("has no road without the machines", async () => {
    const plain = await createTestApi({ listen: true });
    extra.push(plain);
    const device = await pairedDevice(plain);
    const answer = await send(plain, "/api/v1/links", {
      authorization: `Bearer ${device.token}`,
    });
    expect(answer.status).toBe(404);
  });
});
