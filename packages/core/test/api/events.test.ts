import {
  AuthTokenResponse,
  ControlFrame,
  EventEnvelope,
  ReadyFrame,
  ResyncFrame,
} from "@agent-hub/contract";
import { afterEach, describe, expect, it } from "vitest";
import { sendFrame, type WsLike } from "../../src/api/events-socket.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient, fetchHttp, newCommandId } from "../support/device-client.ts";

interface Received {
  ws: WebSocket;
  frames: unknown[];
  next(predicate?: (frame: unknown) => boolean, ms?: number): Promise<unknown>;
  closed: Promise<{ code: number; reason: string; at: number }>;
}

function connect(api: TestApi): Promise<Received> {
  const ws = new WebSocket(`ws://${api.host}/api/v1/events`);
  const frames: unknown[] = [];
  const waiters: Array<{ predicate: (frame: unknown) => boolean; resolve: (f: unknown) => void }> =
    [];
  ws.addEventListener("message", (event) => {
    const frame = JSON.parse(String(event.data));
    frames.push(frame);
    for (const waiter of [...waiters]) {
      if (waiter.predicate(frame)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(frame);
      }
    }
  });
  const closed = new Promise<{ code: number; reason: string; at: number }>((resolve) =>
    ws.addEventListener("close", (event) =>
      resolve({ code: event.code, reason: event.reason, at: Date.now() }),
    ),
  );
  let seen = 0;
  const next = (predicate: (frame: unknown) => boolean = () => true, ms = 2000) =>
    new Promise<unknown>((resolve, reject) => {
      const index = frames.slice(seen).findIndex(predicate);
      if (index >= 0) {
        const frame = frames[seen + index];
        seen += index + 1;
        resolve(frame);
        return;
      }
      const timer = setTimeout(() => reject(new Error("no frame in time")), ms);
      waiters.push({
        predicate,
        resolve: (frame) => {
          clearTimeout(timer);
          seen = frames.length;
          resolve(frame);
        },
      });
    });
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve({ ws, frames, next, closed }));
    ws.addEventListener("error", () => reject(new Error("socket error")));
  });
}

async function signedIn(api: TestApi, name = "Device"): Promise<DeviceClient> {
  const client = await DeviceClient.create(fetchHttp(`http://${api.host}`));
  const code = api.auth.createPairingCode(api.port());
  await client.pair(code.code, name);
  await client.signIn();
  return client;
}

async function authed(api: TestApi, token: string, resume?: { epoch: string; seq: number }) {
  const socket = await connect(api);
  socket.ws.send(JSON.stringify({ op: "auth", token, ...(resume ? { resume } : {}) }));
  const ready = ReadyFrame.parse(await socket.next());
  return { socket, ready };
}

describe("event socket", { timeout: 15_000 }, () => {
  let api: TestApi;
  afterEach(() => api?.close());

  it("answers a valid auth frame with ready and then streams device events", async () => {
    api = await createTestApi({ listen: true });
    const mac = await signedIn(api, "Mac");
    const { socket, ready } = await authed(api, mac.token ?? "");
    expect(ready).toEqual({ op: "ready", epoch: api.bus.epoch, seq: api.bus.seq, replayed: 0 });

    const phone = await signedIn(api, "Phone");
    const paired = EventEnvelope.parse(
      await socket.next((f) => (f as { type?: string }).type === "device.paired"),
    );
    expect(paired).toMatchObject({ epoch: api.bus.epoch, type: "device.paired" });
    expect(paired.data).toMatchObject({ device: { deviceId: phone.deviceId, current: false } });
    expect(paired.seq).toBe(ready.seq + 1);
    socket.ws.close();
  });

  it("closes with 4401 for a bad first frame, a forged token or an expired token", async () => {
    api = await createTestApi({ listen: true, tokenTtlMs: 300 });
    const mac = await signedIn(api);
    for (const frame of [
      "not json",
      JSON.stringify({ op: "ping" }),
      JSON.stringify({ op: "auth", token: "forged" }),
      JSON.stringify({ op: "auth" }),
    ]) {
      const socket = await connect(api);
      socket.ws.send(frame);
      expect((await socket.closed).code, frame).toBe(4401);
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
    const socket = await connect(api);
    socket.ws.send(JSON.stringify({ op: "auth", token: mac.token }));
    expect((await socket.closed).code).toBe(4401);
  });

  it("closes with 4408 when no auth frame arrives in time", async () => {
    api = await createTestApi({ listen: true, wsTimings: { authTimeoutMs: 150 } });
    const socket = await connect(api);
    const started = Date.now();
    const closed = await socket.closed;
    expect(closed.code).toBe(4408);
    expect(closed.at - started).toBeGreaterThanOrEqual(100);
  });

  it("uses a 5 s auth deadline by default", async () => {
    api = await createTestApi({ listen: true });
    const socket = await connect(api);
    const started = Date.now();
    const closed = await socket.closed;
    expect(closed.code).toBe(4408);
    expect(closed.at - started).toBeGreaterThanOrEqual(4800);
    expect(closed.at - started).toBeLessThan(6500);
  });

  it("pings on the interval, answers a client ping with pong, and closes a silent client with 4408", async () => {
    api = await createTestApi({
      listen: true,
      wsTimings: { pingIntervalMs: 100, silenceTimeoutMs: 400 },
    });
    const mac = await signedIn(api);
    const { socket } = await authed(api, mac.token ?? "");
    expect(
      ControlFrame.parse(await socket.next((f) => (f as { op?: string }).op === "ping")),
    ).toEqual({ op: "ping" });
    socket.ws.send(JSON.stringify({ op: "ping" }));
    expect(await socket.next((f) => (f as { op?: string }).op === "pong")).toEqual({ op: "pong" });

    // Keep answering for a while: the socket stays open past the silence timeout.
    const keepAlive = setInterval(() => socket.ws.send(JSON.stringify({ op: "pong" })), 100);
    await new Promise((resolve) => setTimeout(resolve, 600));
    clearInterval(keepAlive);
    expect(socket.ws.readyState).toBe(WebSocket.OPEN);

    const silentFrom = Date.now();
    const closed = await socket.closed;
    expect(closed.code).toBe(4408);
    expect(closed.at - silentFrom).toBeGreaterThanOrEqual(250);
  });

  it("closes with 4401 when the token behind the socket reaches its end", async () => {
    api = await createTestApi({ listen: true, tokenTtlMs: 400 });
    const mac = await signedIn(api);
    const { socket } = await authed(api, mac.token ?? "");
    const closed = await socket.closed;
    expect(closed.code).toBe(4401);
  });

  it("answers a resume with resync: epoch_changed for another epoch, gap for another seq", async () => {
    api = await createTestApi({ listen: true });
    const mac = await signedIn(api);
    const token = mac.token ?? "";

    const other = await authed(api, token, { epoch: "ep_01J00000000000000000000000", seq: 0 });
    expect(ResyncFrame.parse(await other.socket.next())).toEqual({
      op: "resync",
      epoch: api.bus.epoch,
      seq: api.bus.seq,
      reason: "epoch_changed",
    });

    const gap = await authed(api, token, { epoch: api.bus.epoch, seq: api.bus.seq - 1 });
    expect(ResyncFrame.parse(await gap.socket.next()).reason).toBe("gap");

    const equal = await authed(api, token, { epoch: api.bus.epoch, seq: api.bus.seq });
    await expect(equal.socket.next(() => true, 200)).rejects.toThrow("no frame in time");
    for (const s of [other, gap, equal]) s.socket.ws.close();
  });

  it("closes every socket of a revoked device with 4403 at once and tells the others", async () => {
    api = await createTestApi({ listen: true });
    const mac = await signedIn(api, "Mac");
    const phone = await signedIn(api, "Phone");
    const macSocket = (await authed(api, mac.token ?? "")).socket;
    const phoneA = (await authed(api, phone.token ?? "")).socket;
    const phoneB = (await authed(api, phone.token ?? "")).socket;
    expect(api.auth.sockets.count()).toBe(3);

    const response = await mac.command("devices.revoke", {
      commandId: newCommandId(),
      deviceId: phone.deviceId,
    });
    expect(response.status).toBe(200);
    expect((await phoneA.closed).code).toBe(4403);
    expect((await phoneB.closed).code).toBe(4403);
    const revoked = EventEnvelope.parse(
      await macSocket.next((f) => (f as { type?: string }).type === "device.revoked"),
    );
    expect(revoked.data).toEqual({ deviceId: phone.deviceId });
    expect(phoneA.frames.some((f) => (f as { type?: string }).type === "device.revoked")).toBe(
      false,
    );
    expect((await phone.challengeRaw()).status).toBe(401);
    expect(api.auth.sockets.count()).toBe(1);
    macSocket.ws.close();
  });

  it("is reachable via the inject transport too (token issued over inject)", async () => {
    api = await createTestApi({ listen: true });
    const client = await pairedDevice(api);
    expect(AuthTokenResponse.shape.token.safeParse(client.token).success).toBe(true);
    const { ready } = await authed(api, client.token ?? "");
    expect(ready.op).toBe("ready");
  });
});

describe("slow consumer check", () => {
  function fakeSocket(buffered: number) {
    const sent: string[] = [];
    const closes: number[] = [];
    const socket: WsLike = {
      readyState: 1,
      bufferedAmount: buffered,
      send: (data) => sent.push(data),
      close: (code) => closes.push(code ?? 0),
      on: () => undefined,
    };
    return { socket, sent, closes };
  }

  it("sends while the buffer is within 1 MiB", () => {
    const { socket, sent, closes } = fakeSocket(1024 * 1024);
    expect(sendFrame(socket, { op: "ping" }, 1024 * 1024)).toBe(true);
    expect(sent).toEqual(['{"op":"ping"}']);
    expect(closes).toEqual([]);
  });

  it("closes with 4429 when more than 1 MiB is buffered after a send", () => {
    const { socket, closes } = fakeSocket(1024 * 1024 + 1);
    expect(sendFrame(socket, { op: "ping" }, 1024 * 1024)).toBe(false);
    expect(closes).toEqual([4429]);
  });

  it("does nothing on a socket that is not open", () => {
    const { socket, sent } = fakeSocket(0);
    (socket as { readyState: number }).readyState = 3;
    expect(sendFrame(socket, { op: "ping" }, 1)).toBe(false);
    expect(sent).toEqual([]);
  });
});
