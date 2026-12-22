import { afterEach, describe, expect, it, vi } from "vitest";
import { EventSocket, type EventSocketOptions, type SocketSession } from "../src/events.ts";
import { FakeSocket, tick } from "./support/fake-socket.ts";

function setup(options: Partial<EventSocketOptions> = {}) {
  FakeSocket.instances = [];
  let tokens = 0;
  const session: SocketSession & { invalidated: number; forgotten: number } = {
    invalidated: 0,
    forgotten: 0,
    async getToken() {
      tokens += 1;
      return `t${tokens}`;
    },
    invalidateToken() {
      this.invalidated += 1;
    },
    async forget() {
      this.forgotten += 1;
    },
  };
  const socket = new EventSocket({
    session,
    url: () => "ws://localhost:1/api/v1/events",
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    backoffMs: () => 0,
    ...options,
  });
  return { socket, session };
}

const EPOCH = "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";

describe("event socket client", () => {
  it("authenticates with its first frame, answers ping with pong, delivers events", async () => {
    const { socket } = setup();
    const events: unknown[] = [];
    socket.onEvent((event) => events.push(event));
    socket.start();
    await tick();
    const ws = FakeSocket.instances[0];
    if (!ws) throw new Error("no socket");
    ws.open();
    expect(ws.sent).toEqual([{ op: "auth", token: "t1" }]);
    expect(socket.getStatus()).toBe("connecting");
    ws.receive({ op: "ready", epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5", seq: 0, replayed: 0 });
    expect(socket.getStatus()).toBe("live");
    ws.receive({ op: "ping" });
    expect(ws.sent.at(-1)).toEqual({ op: "pong" });
    const event = {
      epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
      seq: 1,
      type: "device.revoked",
      at: "2026-12-01T10:00:00.000Z",
      data: { deviceId: "dev_x" },
    };
    ws.receive(event);
    ws.receive({ nonsense: true });
    expect(events).toEqual([event]);
    socket.stop();
  });

  it("on 4401 drops the token, signs in again and reconnects", async () => {
    const { socket, session } = setup();
    socket.start();
    await tick();
    FakeSocket.instances[0]?.serverClose(4401);
    expect(session.invalidated).toBe(1);
    expect(socket.getStatus()).toBe("reconnecting");
    await tick();
    const second = FakeSocket.instances[1];
    second?.open();
    expect(second?.sent).toEqual([{ op: "auth", token: "t2" }]);
    socket.stop();
  });

  it("on 4403 stops and forgets the device", async () => {
    const { socket, session } = setup();
    socket.start();
    await tick();
    FakeSocket.instances[0]?.serverClose(4403);
    await tick();
    expect(session.forgotten).toBe(1);
    expect(socket.getStatus()).toBe("idle");
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("reconnects with backoff after other closes", async () => {
    const { socket } = setup();
    const statuses: string[] = [];
    socket.subscribeStatus(() => statuses.push(socket.getStatus()));
    socket.start();
    await tick();
    FakeSocket.instances[0]?.serverClose(1006);
    await tick();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(statuses).toContain("reconnecting");
    socket.stop();
  });

  it("sends the resume position read at each connect", async () => {
    let position: { epoch: string; seq: number } | null = null;
    const { socket } = setup({ resume: () => position });
    socket.start();
    await tick();
    FakeSocket.instances[0]?.open();
    expect(FakeSocket.instances[0]?.sent).toEqual([{ op: "auth", token: "t1" }]);
    position = { epoch: EPOCH, seq: 7 };
    FakeSocket.instances[0]?.serverClose(1006);
    await tick();
    FakeSocket.instances[1]?.open();
    expect(FakeSocket.instances[1]?.sent).toEqual([
      { op: "auth", token: "t2", resume: { epoch: EPOCH, seq: 7 } },
    ]);
    socket.stop();
  });

  it("hands ready and resync to control listeners, counts reconnect attempts", async () => {
    const { socket } = setup({ backoffMs: () => 1 });
    const frames: unknown[] = [];
    socket.onControl((frame) => frames.push(frame));
    socket.start();
    await tick();
    expect(socket.getAttempt()).toBe(0);
    FakeSocket.last().serverClose(1006);
    expect(socket.getAttempt()).toBe(1);
    await tick();
    FakeSocket.last().serverClose(1006);
    expect(socket.getAttempt()).toBe(2);
    expect(socket.getStatus()).toBe("reconnecting");
    await tick();
    const ws = FakeSocket.last();
    ws.open();
    ws.receive({ op: "ready", epoch: EPOCH, seq: 3, replayed: 0 });
    ws.receive({ op: "resync", epoch: EPOCH, seq: 3, reason: "gap" });
    ws.receive({ op: "ping" });
    expect(socket.getAttempt()).toBe(0);
    expect(socket.getStatus()).toBe("live");
    expect(frames).toEqual([
      { op: "ready", epoch: EPOCH, seq: 3, replayed: 0 },
      { op: "resync", epoch: EPOCH, seq: 3, reason: "gap" },
    ]);
    socket.stop();
  });

  // The stale and dead timers are real `setTimeout`s: with real sleeps a load spike that delays
  // the stale callback pushes the dead timer past the test's own sleep (stale fires at 55 ms
  // instead of 30, the redial at 85 instead of 60, and the test checks at 80). A fake clock makes
  // the order exact.
  describe("with a fake clock", () => {
    afterEach(() => vi.useRealTimers());
    const settle = () => vi.advanceTimersByTimeAsync(5);

    it("goes stale after silence, pings, recovers on a frame, and redials a dead link", async () => {
      vi.useFakeTimers();
      const { socket } = setup({ staleMs: 30, staleGraceMs: 30 });
      socket.start();
      await settle();
      const ws = FakeSocket.last();
      ws.open();
      ws.receive({ op: "ready", epoch: EPOCH, seq: 0, replayed: 0 });
      await vi.advanceTimersByTimeAsync(30);
      expect(socket.getStatus()).toBe("stale");
      expect(ws.sent.at(-1)).toEqual({ op: "ping" });
      ws.receive({ op: "pong" });
      expect(socket.getStatus()).toBe("live");

      await vi.advanceTimersByTimeAsync(59); // stale again at 30, the dead timer at 60
      expect(ws.closed).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(ws.closed).toBe(1000);
      await settle();
      expect(FakeSocket.instances.length).toBe(2);
      socket.stop();
    });

    it("records the last frame time and checkNow pings at once, redialling when nothing answers", async () => {
      vi.useFakeTimers();
      let clock = 1_000;
      const { socket } = setup({ staleMs: 10_000, staleGraceMs: 30, now: () => clock });
      expect(socket.getLastFrameAt()).toBeNull();
      socket.start();
      await settle();
      const ws = FakeSocket.last();
      ws.open();
      ws.receive({ op: "ready", epoch: EPOCH, seq: 0, replayed: 0 });
      expect(socket.getLastFrameAt()).toBe(1_000);
      clock = 5_000;
      socket.checkNow();
      expect(ws.sent.at(-1)).toEqual({ op: "ping" });
      // An answer within the grace keeps the link.
      ws.receive({ op: "pong" });
      expect(socket.getLastFrameAt()).toBe(5_000);
      await vi.advanceTimersByTimeAsync(50);
      expect(ws.closed).toBeNull();
      // No answer: dropped and redialled.
      socket.checkNow();
      await vi.advanceTimersByTimeAsync(29);
      expect(ws.closed).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(ws.closed).toBe(1000);
      await settle();
      expect(FakeSocket.instances.length).toBe(2);
      socket.stop();
    });
  });

  it("checkNow redials now while waiting on backoff and is a no-op when stopped", async () => {
    const { socket } = setup({ backoffMs: () => 60_000 });
    socket.checkNow();
    expect(FakeSocket.instances.length).toBe(0);
    socket.start();
    await tick();
    const ws = FakeSocket.last();
    ws.open();
    ws.receive({ op: "ready", epoch: EPOCH, seq: 0, replayed: 0 });
    ws.serverClose(1006);
    expect(socket.getStatus()).toBe("reconnecting");
    expect(FakeSocket.instances.length).toBe(1);
    socket.checkNow();
    await tick();
    expect(FakeSocket.instances.length).toBe(2);
    socket.stop();
    socket.checkNow();
    expect(FakeSocket.instances.length).toBe(2);
  });

  it("sends subscribe frames only while live and hands conversation frames to their listeners", async () => {
    const { socket } = setup();
    const frames: unknown[] = [];
    const events: unknown[] = [];
    socket.onConversation((frame) => frames.push(frame));
    socket.onEvent((event) => events.push(event));
    socket.start();
    await tick();
    const ws = FakeSocket.instances[0];
    if (!ws) throw new Error("no socket");
    ws.open();
    const subscribe = { op: "subscribe", sessionId: "s1", after: null } as const;
    expect(socket.send(subscribe)).toBe(false);
    ws.receive({ op: "ready", epoch: EPOCH, seq: 0, replayed: 0 });
    expect(socket.send(subscribe)).toBe(true);
    expect(ws.sent.at(-1)).toEqual(subscribe);
    const ack = { op: "subscription", sessionId: "s1", status: "active" };
    const items = {
      op: "conversation",
      sessionId: "s1",
      items: [
        {
          itemId: "u:0",
          kind: "user_text",
          at: null,
          agentId: null,
          parentToolUseId: null,
          cut: false,
          origin: "elsewhere",
          text: "hi",
        },
      ],
      headItemId: "u:0",
      reset: false,
    };
    ws.receive(ack);
    ws.receive(items);
    ws.receive({ op: "conversation", sessionId: "s1" }); // malformed: dropped
    expect(frames).toEqual([ack, items]);
    expect(events).toEqual([]);
    socket.stop();
    expect(socket.send(subscribe)).toBe(false);
  });
});

describe("start and stop", () => {
  it("restarted while it waits for a token opens one socket only", async () => {
    const waiting: Array<(token: string) => void> = [];
    const { socket } = setup({
      session: {
        getToken: () => new Promise((resolve) => waiting.push(resolve)),
        invalidateToken() {},
        forget: async () => {},
      },
    });
    socket.start();
    socket.stop();
    socket.start();
    for (const answer of waiting) answer("t");
    await tick();
    expect(FakeSocket.instances).toHaveLength(1);
    socket.stop();
  });

  it("goes on after a revocation only when another window paired again", async () => {
    let again = true;
    const { socket } = setup({
      session: { getToken: async () => "t", invalidateToken() {}, forget: async () => again },
    });
    socket.start();
    await tick();
    FakeSocket.last().serverClose(4403);
    await tick();
    expect(FakeSocket.instances).toHaveLength(2);
    again = false;
    FakeSocket.last().serverClose(4403);
    await tick();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(socket.getStatus()).toBe("idle");
  });
});
