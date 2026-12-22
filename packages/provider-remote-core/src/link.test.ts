import type { MachineLinkStatus } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LinkOptions, newerVersion, RemoteLink } from "./link.ts";
import type { MirrorChange } from "./mirror.ts";
import { shiftTimes } from "./parse.ts";
import { EPOCH_2, FakeHub, session, testRecord } from "./test-support.ts";

let hub: FakeHub;
let link: RemoteLink | null;
let states: MachineLinkStatus[];
let changes: MirrorChange[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-12-22T10:00:00.000Z"));
  hub = new FakeHub();
  link = null;
  states = [];
  changes = [];
});
afterEach(() => {
  link?.stop();
  vi.useRealTimers();
});

/** Lets real promises (key signing, response bodies) run without moving the clock. */
async function settle(done?: () => boolean): Promise<void> {
  // Signing runs on a thread of its own, so a wait is bounded by real time (`performance` is not
  // faked), never by a number of turns: 500 of them pass in a few milliseconds.
  const until = performance.now() + 5000;
  for (let i = 0; performance.now() < until; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    if (done ? done() : i > 30) return;
  }
  if (done) throw new Error("timed out");
}

async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 1000) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 1000));
    await settle();
  }
}

const linkState = () => link?.status.link;

async function start(extra: Partial<LinkOptions> = {}): Promise<RemoteLink> {
  link = new RemoteLink({
    record: await testRecord(),
    clientVersion: "0.2.8",
    fetch: hub.fetch,
    WebSocket: hub.WebSocket(),
    ...extra,
  });
  link.onStatus((status) => states.push(status));
  link.onChange((change) => changes.push(change));
  link.start();
  return link;
}

async function online(): Promise<RemoteLink> {
  const made = await start();
  await settle(() => made.status.link === "online");
  return made;
}

const ids = () => [...(link?.state?.sessions.keys() ?? [])];

describe("RemoteLink", () => {
  it("signs in, takes the snapshot and follows the socket with resume", async () => {
    hub.sessions = [session("a")];
    await online();
    expect(link?.status).toMatchObject({ link: "online", version: "0.3.0", os: "windows" });
    expect(hub.socketUrls).toEqual(["wss://pc.example.ts.net:47843/api/v1/events"]);
    expect(hub.socket.sent[0]).toMatchObject({ op: "auth", resume: { seq: 10 } });
    expect(ids()).toEqual(["a"]);
    expect(changes).toEqual([{ kind: "snapshot" }]);
  });

  it("applies events, and a hole in seq is not a loss", async () => {
    await online();
    hub.event("session.added", { session: session("a") }, 15);
    hub.event("session.updated", { session: session("a", { state: "working" }) }, 40);
    // Replayed twice: ignored.
    hub.event("session.removed", { sessionId: "a", projectId: "p", reason: "user" }, 40);
    expect(link?.state?.sessions.get("a")?.state).toBe("working");
    expect(link?.state?.seq).toBe(40);
    expect(hub.count("/api/v1/snapshot")).toBe(1);
  });

  it("reads a new snapshot on resync and applies what arrived meanwhile", async () => {
    await online();
    hub.sessions = [session("a")];
    hub.seq = 20;
    hub.socket.push({ op: "resync", epoch: hub.meta.epoch, seq: 20, reason: "gap" });
    hub.event("session.added", { session: session("b") }, 21);
    await settle(() => ids().length === 2);
    expect(ids()).toEqual(["a", "b"]);
    expect(hub.count("/api/v1/snapshot")).toBe(2);
    expect(states.filter((s) => s.link !== "online")).toEqual([]);
  });

  it("takes a new snapshot after the other core restarted", async () => {
    await online();
    hub.tokens.clear();
    hub.meta.epoch = EPOCH_2;
    hub.sessions = [session("z")];
    hub.socket.drop(1006);
    expect(linkState()).toBe("connecting");
    await pass(1000);
    await settle(() => linkState() === "online");
    expect(link?.state?.epoch).toBe(EPOCH_2);
    expect(ids()).toEqual(["z"]);
  });

  it("keeps an object with an enum value of a newer core and drops an unreadable one", async () => {
    hub.sessions = [
      session("a", { state: "dreaming" as never, activity: { kind: "flying" as never } as never }),
      session("b", {
        state: "dreaming" as never,
        origin: "cloud" as never,
        endReason: "boom" as never,
      }),
      { sessionId: "broken" },
    ];
    await online();
    expect(ids()).toEqual(["b"]);
    expect(link?.state?.sessions.get("b")).toMatchObject({
      state: "idle",
      origin: "unknown",
      endReason: "other",
    });
  });

  it("leaves out what the other hub got from a third one", async () => {
    const provider = { version: "1", state: "on", texts: {}, notices: [] };
    const caps = { sessions: true };
    hub.sessions = [session("a"), session("mac:b", { provider: "mac" })];
    hub.extra = {
      providers: [
        { ...provider, id: "claude", name: "Claude Code", capabilities: caps },
        {
          ...provider,
          id: "mac",
          name: "Agent Hub",
          capabilities: caps,
          machine: {
            label: "Mac",
            link: "online",
            since: "2026-12-22T09:00:00.000Z",
            lastSeenAt: null,
            version: null,
            os: null,
          },
        },
      ],
    };
    await online();
    hub.event("session.updated", { session: session("mac:b", { provider: "mac" }) });
    expect(ids()).toEqual(["a"]);
    expect([...(link?.state?.providers.keys() ?? [])]).toEqual(["claude"]);
  });

  it("moves times into this computer's clock", async () => {
    hub.skewMs = 3_600_000;
    hub.sessions = [session("a", { stateSince: "2026-12-22T11:00:00.000Z" })];
    await online();
    expect(link?.clockOffsetMs).toBe(3_600_000);
    expect(link?.state?.sessions.get("a")?.stateSince).toBe("2026-12-22T10:00:00.000Z");
    hub.event("session.added", {
      session: session("b", { stateSince: "2026-12-22T11:30:00.000Z" }),
    });
    expect(link?.state?.sessions.get("b")?.stateSince).toBe("2026-12-22T10:30:00.000Z");
  });

  it("leaves a small clock difference alone", async () => {
    hub.skewMs = 1500;
    await online();
    expect(link?.clockOffsetMs).toBe(0);
  });

  it("gives up on a peer that freezes and shows offline 30 s later", async () => {
    await online();
    hub.mode = "freeze";
    const sockets = hub.sockets.length;
    await pass(24_000);
    expect(linkState()).toBe("online");
    await pass(2000);
    expect(linkState()).toBe("connecting");
    expect(hub.sockets[sockets - 1]?.closed).toBe(true);
    const lostAt = link?.status.since;
    await pass(31_000);
    expect(link?.status).toMatchObject({ link: "offline", since: lostAt });
    expect(link?.status.lastSeenAt).not.toBeNull();
    hub.mode = "up";
    link?.wake();
    await settle(() => linkState() === "online");
  });

  it("backs off 1, 2, 5, 10, 30 s against a dead core behind a tunnel", async () => {
    hub.mode = "502";
    await start();
    await settle(() => hub.count("/api/meta") === 1);
    for (const [index, delay] of [1000, 2000, 5000, 10_000, 30_000, 30_000].entries()) {
      await pass(delay - 1000);
      expect(hub.count("/api/meta")).toBe(index + 1);
      await pass(1000);
      expect(hub.count("/api/meta")).toBe(index + 2);
    }
    expect(linkState()).toBe("offline");
    hub.mode = "up";
    link?.wake();
    await settle(() => linkState() === "online");
  });

  it("signs in again on 4401 without showing a loss", async () => {
    await online();
    hub.tokens.clear();
    hub.socket.drop(4401);
    await settle(() => hub.sockets.length === 2 && hub.socket.sent.length > 0);
    await settle();
    expect(linkState()).toBe("online");
    expect(states.map((s) => s.link)).toEqual(["online"]);
    expect(hub.count("/api/v1/auth/token")).toBe(2);
    // The mirror was kept: no new snapshot.
    expect(hub.count("/api/v1/snapshot")).toBe(1);
  });

  it("signs in again on 401 and repeats the request once", async () => {
    await online();
    hub.tokens.clear();
    const answer = await link?.request("/api/v1/metrics");
    expect(answer).toMatchObject({ status: 200, body: { path: "/api/v1/metrics" } });
    expect(hub.count("/api/v1/metrics")).toBe(2);
  });

  it("is unpaired on 4403 and stops dialling", async () => {
    await online();
    hub.revoked = true;
    hub.socket.drop(4403);
    expect(linkState()).toBe("unpaired");
    const calls = hub.calls.length;
    await pass(120_000);
    expect(hub.calls.length).toBe(calls);
    await expect(link?.request("/api/v1/x")).rejects.toMatchObject({ code: "unpaired" });
  });

  it("is unpaired when the other hub does not know the device", async () => {
    hub.revoked = true;
    await start();
    await settle(() => linkState() === "unpaired");
    await pass(60_000);
    expect(hub.count("/api/v1/auth/challenge")).toBe(1);
  });

  it("is unpaired when another core answers at the address", async () => {
    hub.coreId = "core_01BX5ZZKBKACTAV9WEVGEMMVRZ";
    await start();
    await settle(() => linkState() === "unpaired");
    expect(link?.state).toBeNull();
  });

  it("comes back from 4429", async () => {
    await online();
    hub.socket.drop(4429);
    expect(linkState()).toBe("connecting");
    await pass(1000);
    await settle(() => linkState() === "online");
    expect(hub.socket.sent[0]).toMatchObject({ resume: { seq: 10 } });
  });

  it("says outdated for a missing feature and recovers after the update", async () => {
    hub.meta.features = [];
    await start();
    await settle(() => linkState() === "outdated");
    expect(link?.status.version).toBe("0.3.0");
    expect(hub.count("/api/v1/auth/challenge")).toBe(0);
    hub.meta.features = ["core-link-1"];
    await pass(30_000);
    await settle(() => linkState() === "online");
  });

  it("says main_outdated for a newer minClientVersion", async () => {
    hub.meta.minClientVersion = "0.3.0";
    await start();
    await settle(() => linkState() === "main_outdated");
  });

  it("refuses a redirect", async () => {
    hub.mode = "redirect";
    await start();
    await settle(() => hub.count("/api/meta") === 1);
    await pass(31_000);
    expect(linkState()).toBe("offline");
    expect(hub.calls.every((path) => path === "/api/meta")).toBe(true);
  });

  it("limits requests to 6 at once, the interactive ones first, and the answer size", async () => {
    await online();
    const done: string[] = [];
    const run = (name: string, interactive: boolean) =>
      link?.request(`/api/v1/slow/${name}`, { interactive }).then(() => done.push(name));
    const all = [1, 2, 3, 4, 5, 6].map((n) => run(`first${n}`, true));
    all.push(run("background", false), run("click", true));
    await settle(() => hub.held.length === 6);
    await settle();
    expect(hub.held.length).toBe(6);
    hub.held.shift()?.();
    await settle(() => hub.calls.includes("/api/v1/slow/click"));
    expect(hub.calls).not.toContain("/api/v1/slow/background");
    for (let i = 0; i < 20; i += 1) {
      hub.held.shift()?.();
      await settle();
    }
    await Promise.all(all);
    expect(done).toHaveLength(8);
    await expect(link?.request("/api/v1/huge")).rejects.toMatchObject({ code: "too_large" });
  });

  it("stops: no timer dials again", async () => {
    await online();
    link?.stop();
    const calls = hub.calls.length;
    await pass(120_000);
    expect(hub.calls.length).toBe(calls);
    await expect(link?.request("/api/v1/x")).rejects.toMatchObject({ code: "stopped" });
  });
});

/** A hub that lies, floods or hangs half way (FB-83 review): the link must end up dialling again. */
describe("RemoteLink against a hostile or broken hub", () => {
  it("gives up when a frame came but `ready` never does", async () => {
    await online();
    hub.authenticate = (socket) => {
      socket.push({ op: "ping" });
      socket.push({ epoch: hub.meta.epoch, seq: 99, type: "x", at: "bad", data: {} });
    };
    hub.socket.drop(1006);
    await pass(1000);
    await settle(() => hub.sockets.length === 2);
    await pass(11_000);
    expect(hub.sockets[1]?.closed).toBe(true);
    await pass(2000);
    expect(hub.sockets.length).toBeGreaterThan(2);
  });

  it("applies nothing before `ready`", async () => {
    hub.authenticate = (socket) => {
      hub.event("session.added", { session: session("early") });
      socket.push({ op: "resync", epoch: hub.meta.epoch, seq: 99, reason: "gap" });
    };
    await start();
    await settle(() => hub.sockets.length === 1 && hub.socket.sent.length === 1);
    await settle();
    expect(ids()).toEqual([]);
    expect(hub.count("/api/v1/snapshot")).toBe(1);
  });

  it("asks for a snapshot itself when `ready` names another epoch and no resync follows", async () => {
    hub.authenticate = (socket) => {
      hub.meta.epoch = EPOCH_2;
      socket.push({ op: "ready", epoch: EPOCH_2, seq: 1, replayed: 0 });
    };
    await start();
    await settle(() => hub.sockets.length === 1);
    await pass(16_000);
    await settle(() => linkState() === "online");
    expect(link?.state?.epoch).toBe(EPOCH_2);
  });

  it("does not read snapshots in a loop when the epoch never settles", async () => {
    await online();
    let n = 0;
    hub.snapshot = () => {
      n += 1;
      const epoch = `ep_01ARZ3NDEKTSV4RRFFQ${String(n).padStart(7, "0")}`;
      // The next event is of yet another boot.
      queueMicrotask(() => hub.event("session.removed", { sessionId: "a" }));
      return { ...FakeHub.prototype.snapshot.call(hub), epoch };
    };
    hub.socket.push({ op: "resync", epoch: hub.meta.epoch, seq: 1, reason: "gap" });
    for (let i = 0; i < 20; i += 1) {
      hub.socket.push({ op: "resync", epoch: hub.meta.epoch, seq: 1, reason: "gap" });
      await settle();
    }
    await pass(60_000);
    expect(n).toBeLessThan(20);
  });

  it("backs off from a hub that accepts and closes again", async () => {
    await online();
    hub.onReady = (socket) => queueMicrotask(() => socket.drop(1006));
    hub.socket.drop(1006);
    await pass(60_000);
    // 1, 2, 5, 10, 30 s, not once a second.
    expect(hub.sockets.length).toBeLessThan(8);
  });

  it("drops the socket when too much arrives while a snapshot is read", async () => {
    await online();
    const socket = hub.socket;
    hub.mode = "freeze";
    socket.push({ op: "resync", epoch: hub.meta.epoch, seq: 1, reason: "gap" });
    for (let i = 0; i < 12; i += 1) {
      hub.sockets[0]?.push({
        epoch: hub.meta.epoch,
        seq: 100 + i,
        type: "x",
        at: "2026-12-22T10:00:00.000Z",
        data: { filler: "x".repeat(1024 * 1024) },
      });
    }
    expect(socket.closed).toBe(true);
  });

  it("tries again after an error code that sounds like a state of its own", async () => {
    const real = hub.fetch;
    let refuse = true;
    await start({
      fetch: async (input, init) =>
        refuse && String(input).endsWith("/challenge")
          ? new Response(JSON.stringify({ error: { code: "unpaired" } }), { status: 400 })
          : real(input, init),
    });
    await settle(() => hub.count("/api/meta") === 1);
    await settle();
    refuse = false;
    await pass(1000);
    await settle(() => linkState() === "online");
  });

  it("takes an unreadable core for a broken answer, not for a revoked pairing", async () => {
    hub.extra = { core: "?" };
    await start();
    await settle(() => hub.count("/api/v1/snapshot") === 1);
    await settle();
    expect(linkState()).toBe("connecting");
    hub.extra = {};
    await pass(1000);
    await settle(() => linkState() === "online");
  });

  it("never sends a request that waited past its time, and lets an urgent one pass", async () => {
    await online();
    for (let n = 0; n < 6; n += 1) link?.request(`/api/v1/slow/${n}`).catch(() => undefined);
    await settle(() => hub.held.length === 6);
    const late = link
      ?.request("/api/v1/late", { timeoutMs: 5000 })
      .catch((e: { code: string }) => e.code);
    expect((await link?.request("/api/v1/now", { urgent: true, timeoutMs: 5000 }))?.status).toBe(
      200,
    );
    await vi.advanceTimersByTimeAsync(6000);
    for (const release of hub.held.splice(0)) release();
    expect(await late).toBe("timeout");
    expect(hub.calls).not.toContain("/api/v1/late");
  });

  it("dials on although slow requests hold every slot", async () => {
    await online();
    const all = Array.from({ length: 12 }, (_, n) =>
      link?.request(`/api/v1/slow/${n}`).catch(() => undefined),
    );
    await settle(() => hub.held.length === 6);
    hub.socket.drop(1006);
    await pass(1000);
    await settle(() => linkState() === "online");
    for (let i = 0; i < 20; i += 1) {
      hub.held.shift()?.();
      await settle();
    }
    await Promise.all(all);
  });

  it("does not let an event listener's error end the worker", async () => {
    await online();
    link?.onChange((change) => {
      if (change.kind === "event") throw new RangeError("boom");
    });
    expect(() => hub.event("session.added", { session: session("a") })).not.toThrow();
    expect(linkState()).toBe("connecting");
    await pass(1000);
    await settle(() => linkState() === "online");
  });
});

describe("Mirror limits", () => {
  it("keeps at most 5000 sessions, from the snapshot and from events", async () => {
    hub.sessions = Array.from({ length: 5100 }, (_, n) => session(`s${n}`));
    await online();
    expect(link?.state?.sessions.size).toBe(5000);
    hub.event("session.added", { session: session("more") });
    expect(link?.state?.sessions.size).toBe(5000);
    hub.event("session.updated", { session: session("s1", { state: "working" }) });
    expect(link?.state?.sessions.get("s1")?.state).toBe("working");
  });
});

describe("shiftTimes", () => {
  it("leaves a time it cannot move, and never touches a prototype", () => {
    const hostile = JSON.parse(
      '{"at":1,"createdAt":"2026-13-45T99:99:99.999Z","since":"0000-01-01T00:00:00.000Z","__proto__":{"admin":true}}',
    );
    const out = shiftTimes(hostile, 5000);
    expect(out.createdAt).toBe("2026-13-45T99:99:99.999Z");
    expect(out.since).toBe("0000-01-01T00:00:00.000Z");
    expect(out.admin).toBeUndefined();
  });
});

describe("newerVersion", () => {
  it("compares the numbers, not the text", () => {
    expect(newerVersion("0.10.0", "0.9.9")).toBe(true);
    expect(newerVersion("0.2.8", "0.2.8")).toBe(false);
    expect(newerVersion("0.1.0", "0.2.0-rc.1")).toBe(false);
  });
});
