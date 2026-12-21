import type { EventEnvelope } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { statusOfEvent, updateInstalling, updateReady } from "./updates.ts";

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
