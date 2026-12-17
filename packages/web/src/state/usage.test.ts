/** FB-49 P8: the usage store reads once, follows `provider.usage`, re-reads on `ready`, refreshes. */
import { type EventEnvelope, EventTypes, type UsageSnapshot } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client.ts";
import { UsageStore } from "./usage.ts";

const snap = (pct: number): UsageSnapshot => ({
  indicator: { valuePct: pct, label: `${pct}%`, tone: "ok" },
  panel: { title: "t", sections: [] },
  fetchedAt: "2026-12-17T10:00:00.000Z",
  refreshable: true,
});

function rig(fetchImpl: (provider: string) => Promise<UsageSnapshot>) {
  let onEvent: (event: EventEnvelope) => void = () => {};
  let onControl: (frame: never) => void = () => {};
  const fetched: string[] = [];
  const refreshed: string[] = [];
  const store = new UsageStore({
    socket: {
      onEvent: (listener) => {
        onEvent = listener;
        return () => {};
      },
      onControl: (listener) => {
        onControl = listener as never;
        return () => {};
      },
    },
    authed: (action) => action("tok"),
    fetch: async (_token, provider) => {
      fetched.push(provider);
      return fetchImpl(provider);
    },
    refresh: async (_token, provider) => {
      refreshed.push(provider);
      return snap(40);
    },
  });
  return {
    store,
    fetched,
    refreshed,
    event: (data: unknown) =>
      onEvent({ type: EventTypes.providerUsage, seq: 1, epoch: "e", data } as never),
    control: () => onControl({ type: "ready" } as never),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("UsageStore", () => {
  it("reads a provider once and keeps the snapshot", async () => {
    const r = rig(async () => snap(57));
    r.store.ensure("claude");
    r.store.ensure("claude");
    await flush();
    expect(r.fetched).toEqual(["claude"]);
    expect(r.store.getState().get("claude")?.snapshot?.indicator?.valuePct).toBe(57);
  });

  it("remembers a 404 as none and lets provider.usage replace it", async () => {
    const r = rig(async () => {
      throw new ApiError(404, "not_found", "none");
    });
    r.store.ensure("claude");
    await flush();
    expect(r.store.getState().get("claude")?.snapshot).toBeNull();
    r.store.ensure("claude");
    await flush();
    expect(r.fetched).toHaveLength(1);
    r.event({ provider: "claude", usage: snap(30) });
    expect(r.store.getState().get("claude")?.snapshot?.indicator?.valuePct).toBe(30);
    r.event({ provider: "claude", usage: null });
    expect(r.store.getState().get("claude")?.snapshot).toBeNull();
  });

  it("re-reads the ensured providers when the socket is ready again", async () => {
    const r = rig(async () => snap(50));
    r.store.ensure("claude");
    await flush();
    r.control();
    await flush();
    expect(r.fetched).toEqual(["claude", "claude"]);
  });

  it("refresh posts the command, adopts its answer and is not re-entered", async () => {
    const r = rig(async () => snap(50));
    r.store.ensure("claude");
    await flush();
    const first = r.store.refresh("claude");
    expect(r.store.getState().get("claude")?.refreshing).toBe(true);
    void r.store.refresh("claude");
    await first;
    expect(r.refreshed).toEqual(["claude"]);
    expect(r.store.getState().get("claude")).toMatchObject({ refreshing: false });
    expect(r.store.getState().get("claude")?.snapshot?.indicator?.valuePct).toBe(40);
  });

  it("ignores a GET that resolves after a newer provider.usage event", async () => {
    let release: (s: UsageSnapshot) => void = () => {};
    const r = rig(() => new Promise<UsageSnapshot>((resolve) => (release = resolve)));
    r.store.ensure("claude");
    r.event({ provider: "claude", usage: snap(10) });
    release(snap(90));
    await flush();
    expect(r.store.getState().get("claude")?.snapshot?.indicator?.valuePct).toBe(10);
  });

  it("a failed read is tried again on the next ensure", async () => {
    let n = 0;
    const r = rig(async () => {
      n += 1;
      if (n === 1) throw new Error("net");
      return snap(20);
    });
    r.store.ensure("claude");
    await flush();
    expect(r.store.getState().get("claude")).toBeUndefined();
    r.store.ensure("claude");
    await flush();
    expect(r.store.getState().get("claude")?.snapshot?.indicator?.valuePct).toBe(20);
  });
});
