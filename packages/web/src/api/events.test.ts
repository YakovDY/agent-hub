import { describe, expect, it } from "vitest";
import { EventSocket, type SocketSession } from "./events.ts";

class FakeSocket extends EventTarget {
  static instances: FakeSocket[] = [];
  readonly url: string;
  sent: unknown[] = [];
  closed: number | null = null;
  constructor(url: string) {
    super();
    this.url = url;
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code = 1000) {
    this.closed = code;
  }
  open() {
    this.dispatchEvent(new Event("open"));
  }
  receive(frame: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
  serverClose(code: number) {
    this.dispatchEvent(new CloseEvent("close", { code }));
  }
}

function setup() {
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
  });
  return { socket, session };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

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
});
