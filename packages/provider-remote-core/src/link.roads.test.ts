/** FB-116: the link's roads, against a fake hub behind a fake gateway. */
import type { MachineLinkStatus } from "@agent-hub/contract";
import type { ViaRoad } from "@agent-hub/contract/provider/v2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LinkOptions, RemoteLink } from "./link.ts";
import { PROBE_MS } from "./road.ts";
import { CORE_ID, FakeHub, ORIGIN, session, settle, testRecord } from "./test-support.ts";

const GATE = "core_01BX5ZZKBKACTAV9WEVGEMMVRZ";
const GATE_2 = "core_01CX5ZZKBKACTAV9WEVGEMMVRZ";
const base = (gate: string) => `https://${gate}.example/api/v1/via/${CORE_ID}`;
const road = (gate: string, token = "g1"): ViaRoad => ({
  via: [gate],
  base: base(gate),
  gate: token,
});

/** The gateways in front of the fake hub: each takes one token, or does not answer. */
class Net {
  readonly hub = new FakeHub();
  readonly gates = new Map([
    [GATE, { token: "g1", up: true, refuse: null as string | null }],
    [GATE_2, { token: "g1", up: true, refuse: null as string | null }],
  ]);
  direct: "up" | "down" = "up";
  readonly taken: string[] = [];

  readonly fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(ORIGIN)) {
      this.taken.push("direct");
      if (this.direct === "down") throw new TypeError("fetch failed");
      return this.hub.fetch(input, init);
    }
    const host = new URL(url).hostname.split(".")[0];
    const gate = [...this.gates.keys()].find((one) => one.toLowerCase() === host) as string;
    const front = this.gates.get(gate);
    this.taken.push(gate);
    if (!front?.up) throw new TypeError("fetch failed");
    const given = new Headers(init?.headers).get("x-agent-hub-gate");
    const refuse = front.refuse ?? (given === front.token ? null : "unauthenticated");
    if (refuse !== null) {
      const status = refuse === "unauthenticated" ? 401 : refuse.startsWith("gateway_") ? 502 : 403;
      return new Response(
        JSON.stringify({ error: { code: refuse, message: "", details: { at: "gateway" } } }),
        { status },
      );
    }
    return this.hub.fetch(url.replace(base(gate), ORIGIN), init);
  };
}

let net: Net;
let link: RemoteLink | null;
let states: MachineLinkStatus[];
let renewed: string[][];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-12-28T10:00:00.000Z"));
  net = new Net();
  net.hub.sessions = [session("a")];
  link = null;
  states = [];
  renewed = [];
});
afterEach(() => {
  link?.stop();
  vi.useRealTimers();
});

async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 1000) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 1000));
    await settle();
  }
}

async function start(
  origin: string | null,
  roads: ViaRoad[],
  extra: Partial<LinkOptions> = {},
): Promise<RemoteLink> {
  const record = await testRecord();
  link = new RemoteLink({
    record: { ...record, origin, roads },
    clientVersion: "0.2.8",
    fetch: net.fetch,
    WebSocket: net.hub.WebSocket(),
    renewRoad: (via) => renewed.push(via),
    ...extra,
  });
  link.onStatus((status) => states.push(status));
  link.start();
  return link;
}

const up = (made: RemoteLink) => settle(() => made.status.link === "online");
const on = () => link?.status.roadCores;

describe("RemoteLink over roads", () => {
  it("goes through a gateway with its token on every request and on the socket", async () => {
    const made = await start(null, [road(GATE)]);
    await up(made);
    expect(on()).toEqual([GATE]);
    expect(net.hub.socketUrls.at(-1)).toBe(`${base(GATE).replace("https", "wss")}/api/v1/events`);
    expect(net.hub.socketOptions.at(-1)).toEqual({ headers: { "x-agent-hub-gate": "g1" } });
    await expect(made.streamAuth()).resolves.toMatchObject({
      origin: base(GATE),
      headers: { "x-agent-hub-gate": "g1" },
    });
  });

  it("prefers its own address and falls back without losing what it mirrors", async () => {
    const made = await start(ORIGIN, [road(GATE)]);
    await up(made);
    expect(on()).toEqual([]);
    expect(net.taken.filter((one) => one !== "direct")).toEqual([]);
    net.direct = "down";
    net.hub.socket.drop(1006);
    await pass(1000);
    await up(made);
    expect(on()).toEqual([GATE]);
    expect([...(made.state?.sessions.keys() ?? [])]).toEqual(["a"]);
    // The same hub in the same run: no second snapshot.
    expect(net.hub.count("/api/v1/snapshot")).toBe(1);
  });

  it("moves back to its own address once that answers, with no loss shown", async () => {
    net.direct = "down";
    const made = await start(ORIGIN, [road(GATE)]);
    await up(made);
    states.length = 0;
    await pass(PROBE_MS);
    expect(on()).toEqual([GATE]);
    net.direct = "up";
    await pass(PROBE_MS);
    await settle(() => on()?.length === 0);
    expect(states.map((one) => one.link)).toEqual(["online"]);
  });

  it("asks once for a new token when the gateway no longer takes it", async () => {
    const front = net.gates.get(GATE) as { token: string };
    front.token = "g2";
    const made = await start(null, [road(GATE)]);
    await settle(() => renewed.length === 1);
    made.setRoads(null, [road(GATE, "g2")]);
    await up(made);
    expect(renewed).toEqual([[GATE]]);
  });

  it.each(["right_missing", "device_unknown", "gateway_computer_unknown"])(
    "tries the next road on %s and is never unpaired by it",
    async (code) => {
      (net.gates.get(GATE) as { refuse: string | null }).refuse = code;
      const made = await start(null, [road(GATE), road(GATE_2)]);
      for (let i = 0; i < 3 && made.status.link !== "online"; i += 1) await pass(5000);
      await up(made);
      expect(on()).toEqual([GATE_2]);
      expect(states.map((one) => one.link)).not.toContain("unpaired");
    },
  );

  it("is offline, not unpaired, without a road, and takes one that comes", async () => {
    const made = await start(null, []);
    await pass(40_000);
    expect(made.status.link).toBe("offline");
    made.setRoads(null, [road(GATE)]);
    await up(made);
  });

  it("leaves a road that was taken away", async () => {
    const made = await start(null, [road(GATE)]);
    await up(made);
    made.setRoads(null, []);
    await settle(() => made.status.link === "connecting");
    await pass(40_000);
    expect(made.status.link).toBe("offline");
  });

  it("takes a socket the gateway closed for the road's end, not the pairing's", async () => {
    const made = await start(null, [road(GATE)]);
    await up(made);
    net.hub.socket.drop(4403, "gateway: right taken back");
    await settle();
    expect(made.status.link).toBe("connecting");
    expect(renewed).toEqual([[GATE]]);
  });

  it("comes back at once after the gateway's token ran out", async () => {
    const made = await start(null, [road(GATE)]);
    await up(made);
    states.length = 0;
    net.hub.socket.drop(4401, "gateway: token expired");
    await settle(() => renewed.length === 1);
    made.setRoads(null, [road(GATE)]);
    await settle(() => net.hub.sockets.length === 2);
    expect(states).toEqual([]);
  });

  it("is unpaired by the computer's own word through a gateway", async () => {
    net.hub.revoked = true;
    const made = await start(ORIGIN, [road(GATE)]);
    await settle(() => made.status.link === "unpaired");
  });

  it("does not take another computer at its address for a revoked pairing", async () => {
    const made = await start(ORIGIN, [road(GATE)], {
      // Whatever sits at the address does not know our device; the gateway does not answer.
      fetch: async (input, init) =>
        String(input) === `${ORIGIN}/api/v1/auth/challenge`
          ? new Response(JSON.stringify({ error: { code: "device_unknown" } }), { status: 401 })
          : net.fetch(input, init),
    });
    (net.gates.get(GATE) as { up: boolean }).up = false;
    await pass(3000);
    expect(made.status.link).not.toBe("unpaired");
  });
});
