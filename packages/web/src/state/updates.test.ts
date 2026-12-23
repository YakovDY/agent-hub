import type { EventEnvelope } from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.ts";
import { statusOfEvent, UpdatesStore, updateInstalling, updateReady } from "./updates.ts";

const status = {
  state: "ready",
  version: "0.8.0",
  checkedAt: null,
  offer: null,
  reason: null,
  failedVersion: null,
  previous: null,
};

function event(type: string, data: unknown): EventEnvelope {
  return { type, data } as unknown as EventEnvelope;
}

describe("updates store helpers", () => {
  it("reads the status of an updates.changed event only", () => {
    expect(statusOfEvent(event("updates.changed", { updates: status }))?.state).toBe("ready");
    expect(statusOfEvent(event("updates.changed", { updates: { state: 1 } }))).toBeNull();
    expect(statusOfEvent(event("health.updated", { updates: status }))).toBeNull();
  });

  it("the dot is for a ready update; installing means a lost link is expected", () => {
    const of = (state: string) => ({ status: { ...status, state } as never });
    expect(updateReady(of("ready"))).toBe(true);
    expect(updateReady(of("waiting"))).toBe(false);
    expect(updateReady({ status: null })).toBe(false);
    expect(updateInstalling(of("installing"))).toBe(true);
    expect(updateInstalling(of("ready"))).toBe(false);
  });
});

describe("updates store: refusals", () => {
  function storeRefusing(refusal: ApiError): UpdatesStore {
    const store = new UpdatesStore();
    store.start({
      authed: async () => {
        throw refusal;
      },
      socket: { onEvent: () => () => {} },
    });
    return store;
  }

  it("a consent refusal with no_plan asks nothing: it says so", async () => {
    const store = storeRefusing(
      new ApiError(409, "update_settings_consent", "no", undefined, { reason: "no_plan" }),
    );
    await store.install("1.1.0", true);
    expect(store.getState()).toMatchObject({ error: "no_plan", consentDemanded: false });
  });

  it("a plain consent refusal asks the user", async () => {
    const store = storeRefusing(new ApiError(409, "update_settings_consent", "consent"));
    await store.install("1.1.0", false);
    expect(store.getState()).toMatchObject({
      error: "update_settings_consent",
      consentDemanded: true,
    });
  });
});

describe("updates store: the automatic install switch", () => {
  it("sends updates.configure and adopts the answer", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      if (body === null) return Response.json(status);
      calls.push({ url: String(url), body });
      return Response.json({
        commandId: body.commandId,
        status: "accepted",
        result: { updates: { ...status, autoInstall: true } },
      });
    });
    const store = new UpdatesStore();
    store.start({ authed: (call) => call("token"), socket: { onEvent: () => () => {} } });
    await store.configure(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("/api/v1/commands/updates.configure");
    expect(calls[0]?.body).toMatchObject({ autoInstall: true });
    expect(store.getState().status?.autoInstall).toBe(true);
    vi.unstubAllGlobals();
  });
});
