/** Phone link health (AD-77): foreground/online ping, banner, wait for the link. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventSocket } from "../api/events.ts";
import { formatTimeSeconds } from "../i18n/format.ts";
import { t } from "../i18n/uk.ts";
import { FakeSocket, tick } from "../testing/fake-socket.ts";
import { linkView, waitForLink, watchLink } from "./link-health.ts";

const EPOCH = "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";

class Target extends EventTarget {
  visibilityState = "visible";
}

afterEach(() => {
  vi.useRealTimers();
});

describe("watchLink", () => {
  it("checks the link when the document turns visible or the network returns, and stops on remove", () => {
    const doc = new Target();
    const win = new Target();
    const checkNow = vi.fn();
    const remove = watchLink({ socket: { checkNow }, doc, win });
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(checkNow).toHaveBeenCalledTimes(1);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(checkNow).toHaveBeenCalledTimes(1);
    win.dispatchEvent(new Event("online"));
    expect(checkNow).toHaveBeenCalledTimes(2);
    remove();
    win.dispatchEvent(new Event("online"));
    expect(checkNow).toHaveBeenCalledTimes(2);
  });
});

describe("linkView", () => {
  it("is live only with a live socket and a live roster", () => {
    expect(linkView("live", "live", 1)).toEqual({ live: true, banner: null });
    expect(linkView("live", "resyncing", 1)).toEqual({
      live: false,
      banner: t("link.catchingUp"),
    });
    expect(linkView("stale", "live", 1).live).toBe(false);
  });

  it("shows the unreachable banner with the last update once a frame was seen", () => {
    const at = Date.parse("2026-12-03T10:15:30");
    const view = linkView("stale", "live", at);
    expect(view.live).toBe(false);
    expect(view.banner).toBe(t("link.unreachable", { time: formatTimeSeconds(at) }));
    expect(linkView("connecting", "loading", null).banner).toBe(t("link.connecting"));
  });
});

describe("waitForLink", () => {
  it("resolves true once live with a frame after `since`, false on timeout", async () => {
    vi.useFakeTimers();
    let status: "live" | "reconnecting" = "reconnecting";
    let last: number | null = 100;
    const checkNow = vi.fn();
    const socket = { getStatus: () => status, getLastFrameAt: () => last, checkNow };
    const result = waitForLink(socket, 200, { timeoutMs: 5_000, pollMs: 100 });
    await vi.advanceTimersByTimeAsync(300);
    status = "live"; // live, but the last frame is older than the failure
    await vi.advanceTimersByTimeAsync(300);
    last = 250;
    await vi.advanceTimersByTimeAsync(200);
    await expect(result).resolves.toBe(true);
    expect(checkNow).toHaveBeenCalledTimes(1);

    const never = waitForLink(
      { getStatus: () => "reconnecting", getLastFrameAt: () => null, checkNow: () => {} },
      0,
      { timeoutMs: 1_000, pollMs: 100 },
    );
    await vi.advanceTimersByTimeAsync(1_200);
    await expect(never).resolves.toBe(false);
  });
});

describe("silent link on a fake socket", () => {
  it("goes stale after 60 s, banners, pings on a visible event and is live again after ready", async () => {
    FakeSocket.instances = [];
    const socket = new EventSocket({
      session: { getToken: async () => "t", invalidateToken() {}, forget: async () => {} },
      url: () => "ws://localhost:1/api/v1/events",
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      backoffMs: () => 0,
      staleMs: 40,
      staleGraceMs: 400,
    });
    socket.start();
    await tick();
    const ws = FakeSocket.last();
    ws.open();
    ws.receive({ op: "ready", epoch: EPOCH, seq: 0, replayed: 0 });
    expect(linkView(socket.getStatus(), "live", socket.getLastFrameAt()).live).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 60));
    const view = linkView(socket.getStatus(), "live", socket.getLastFrameAt());
    expect(view.live).toBe(false);
    expect(view.banner).toMatch(/^Хаб недоступний — останнє оновлення /);

    const doc = new Target();
    watchLink({ socket, doc, win: new Target() });
    const pings = () => ws.sent.filter((f) => (f as { op: string }).op === "ping").length;
    const before = pings();
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(pings()).toBe(before); // already stale: its ping is out and the grace is running

    ws.receive({ op: "pong" });
    expect(linkView(socket.getStatus(), "live", socket.getLastFrameAt()).live).toBe(true);
    socket.stop();
  });
});

function liveSocket() {
  FakeSocket.instances = [];
  return new EventSocket({
    session: { getToken: async () => "t", invalidateToken() {}, forget: async () => {} },
    url: () => "ws://localhost:1/api/v1/events",
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    backoffMs: () => 0,
    staleMs: 10_000,
    staleGraceMs: 10_000,
  });
}

describe("foreground and reconnect on a fake socket", () => {
  it("pings at once when the document turns visible on a live socket", async () => {
    const socket = liveSocket();
    socket.start();
    await tick();
    const ws = FakeSocket.last();
    ws.open();
    ws.receive({ op: "ready", epoch: EPOCH, seq: 0, replayed: 0 });
    const doc = new Target();
    const remove = watchLink({ socket, doc, win: new Target() });
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(ws.sent.at(-1)).toEqual({ op: "ping" });
    remove();
    socket.stop();
  });

  it("is live again after a drop, a redial and the new ready frame", async () => {
    const socket = liveSocket();
    socket.start();
    await tick();
    const first = FakeSocket.last();
    first.open();
    first.receive({ op: "ready", epoch: EPOCH, seq: 0, replayed: 0 });
    first.serverClose(1006);
    expect(linkView(socket.getStatus(), "live", socket.getLastFrameAt()).live).toBe(false);
    await tick();
    const second = FakeSocket.last();
    expect(second).not.toBe(first);
    second.open();
    second.receive({ op: "ready", epoch: EPOCH, seq: 0, replayed: 0 });
    expect(linkView(socket.getStatus(), "live", socket.getLastFrameAt())).toEqual({
      live: true,
      banner: null,
    });
    socket.stop();
  });
});
