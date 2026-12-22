import { AuthTokenResponse, ControlFrame, EventEnvelope, ResyncFrame } from "@agent-hub/contract";
import { afterEach, describe, expect, it } from "vitest";
import { sendFrame, type WsLike } from "../../src/api/events-socket.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { newCommandId } from "../support/device-client.ts";
import { authed, connect, signedIn } from "../support/ws.ts";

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

  it("replays the events missed since a resume position, in order, without resync", async () => {
    api = await createTestApi({ syntheticEvents: true, listen: true });
    const mac = await signedIn(api);
    const token = mac.token ?? "";
    const first = await authed(api, token);
    const position = { epoch: first.ready.epoch, seq: first.ready.seq };
    first.socket.ws.close();
    await first.socket.closed;

    api.bus.publish("project.updated", { n: 1 });
    api.bus.publish("project.updated", { n: 2 });
    const again = await authed(api, token, position);
    expect(again.ready).toEqual({
      op: "ready",
      epoch: api.bus.epoch,
      seq: position.seq + 2,
      replayed: 2,
    });
    const replayed = [
      EventEnvelope.parse(await again.socket.next()),
      EventEnvelope.parse(await again.socket.next()),
    ];
    expect(replayed.map((e) => [e.seq, e.data])).toEqual([
      [position.seq + 1, { n: 1 }],
      [position.seq + 2, { n: 2 }],
    ]);
    // Live events follow the replay with the next seq; no resync was sent.
    api.bus.publish("project.updated", { n: 3 });
    expect(EventEnvelope.parse(await again.socket.next()).seq).toBe(position.seq + 3);
    expect(again.socket.frames.some((f) => (f as { op?: string }).op === "resync")).toBe(false);
    again.socket.ws.close();
  });

  it("answers a resume at the current seq with ready only", async () => {
    api = await createTestApi({ listen: true });
    const mac = await signedIn(api);
    const equal = await authed(api, mac.token ?? "", { epoch: api.bus.epoch, seq: api.bus.seq });
    expect(equal.ready.replayed).toBe(0);
    await expect(equal.socket.next(() => true, 200)).rejects.toThrow("no frame in time");
    equal.socket.ws.close();
  });

  it("answers another epoch with epoch_changed and a future seq with gap", async () => {
    api = await createTestApi({ listen: true });
    const mac = await signedIn(api);
    const token = mac.token ?? "";

    const other = await authed(api, token, { epoch: "ep_01J00000000000000000000000", seq: 0 });
    expect(other.ready.replayed).toBe(0);
    expect(ResyncFrame.parse(await other.socket.next())).toEqual({
      op: "resync",
      epoch: api.bus.epoch,
      seq: api.bus.seq,
      reason: "epoch_changed",
    });

    const future = await authed(api, token, { epoch: api.bus.epoch, seq: api.bus.seq + 1 });
    expect(ResyncFrame.parse(await future.socket.next()).reason).toBe("gap");
    for (const s of [other, future]) s.socket.ws.close();
  });

  it("answers a resume older than 2,000 events with gap", async () => {
    api = await createTestApi({ syntheticEvents: true, listen: true });
    const mac = await signedIn(api);
    const token = mac.token ?? "";
    const from = api.bus.seq;
    for (let i = 0; i < 2_000; i += 1) api.bus.publish("test.event", { i });
    const full = await authed(api, token, { epoch: api.bus.epoch, seq: from });
    expect(full.ready.replayed).toBe(2_000);
    full.socket.ws.close();

    api.bus.publish("test.event", { i: 2_000 });
    const gap = await authed(api, token, { epoch: api.bus.epoch, seq: from });
    expect(gap.ready).toMatchObject({ seq: from + 2_001, replayed: 0 });
    expect(ResyncFrame.parse(await gap.socket.next())).toEqual({
      op: "resync",
      epoch: api.bus.epoch,
      seq: from + 2_001,
      reason: "gap",
    });
    gap.socket.ws.close();
  });

  it("answers a resume older than 15 minutes with gap", async () => {
    api = await createTestApi({ syntheticEvents: true, listen: true, fakeClock: true });
    const mac = await signedIn(api);
    const token = mac.token ?? "";
    const from = api.bus.seq;
    api.bus.publish("test.event", {});
    api.clock.now += 15 * 60_000;
    const kept = await authed(api, token, { epoch: api.bus.epoch, seq: from });
    expect(kept.ready.replayed).toBe(1);
    kept.socket.ws.close();

    api.clock.now += 1;
    const gap = await authed(api, token, { epoch: api.bus.epoch, seq: from });
    expect(gap.ready.replayed).toBe(0);
    expect(ResyncFrame.parse(await gap.socket.next()).reason).toBe("gap");
    gap.socket.ws.close();
  });

  it("holds event frames during a reconcile and sends resync {reason: reconcile} at its end", async () => {
    api = await createTestApi({ syntheticEvents: true, listen: true });
    const mac = await signedIn(api);
    const token = mac.token ?? "";
    const { socket, ready } = await authed(api, token);

    api.bus.hold();
    api.bus.publish("project.updated", { held: 1 });
    // A socket that authenticates while held gets ready (and its replay) as usual.
    const late = await authed(api, token, { epoch: api.bus.epoch, seq: ready.seq });
    expect(late.ready).toMatchObject({ seq: ready.seq + 1, replayed: 1 });
    api.bus.publish("project.updated", { held: 2 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Only the ready frame so far: no held event went out live.
    expect(socket.frames).toEqual([ready]);

    api.bus.release("reconcile");
    const expected = {
      op: "resync",
      epoch: api.bus.epoch,
      seq: ready.seq + 2,
      reason: "reconcile",
    };
    expect(ResyncFrame.parse(await socket.next())).toEqual(expected);
    expect(socket.frames).toEqual([ready, expected]);
    const lateResync = await late.socket.next((f) => (f as { op?: string }).op === "resync");
    expect(lateResync).toEqual(expected);
    // The late socket: ready, its replay of the first held event, then the resync only.
    expect(late.socket.frames).toEqual([
      late.ready,
      expect.objectContaining({ seq: ready.seq + 1, data: { held: 1 } }),
      expected,
    ]);

    // Live delivery resumes after the release.
    api.bus.publish("project.updated", { live: 3 });
    expect(EventEnvelope.parse(await socket.next()).seq).toBe(ready.seq + 3);
    socket.ws.close();
    late.socket.ws.close();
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
