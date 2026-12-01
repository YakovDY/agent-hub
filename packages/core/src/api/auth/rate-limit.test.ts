import { describe, expect, it } from "vitest";
import { TokenBucket } from "./rate-limit.ts";

describe("token bucket", () => {
  it("allows the capacity per minute, refusing the next, and refills over time", () => {
    const clock = { now: 0 };
    const bucket = new TokenBucket({ capacity: 10, now: () => clock.now });
    for (let i = 0; i < 10; i += 1) expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);

    clock.now += 5_999; // just under one token (60 s / 10)
    expect(bucket.take()).toBe(false);
    clock.now += 1;
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);

    clock.now += 60_000;
    for (let i = 0; i < 10; i += 1) expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
  });

  it("never fills above capacity after a long idle", () => {
    const clock = { now: 0 };
    const bucket = new TokenBucket({ capacity: 30, now: () => clock.now });
    clock.now += 3_600_000;
    for (let i = 0; i < 30; i += 1) expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
  });
});
