/** FB-49 P8: the host `rate_limit` frame and the one conversion point of the SDK event. */
import { describe, expect, it } from "vitest";
import { HostToCoreFrame, parseRateLimitInfo } from "../src/protocol/v1.ts";

describe("parseRateLimitInfo", () => {
  it("converts unifiedWindows fractions and epoch seconds", () => {
    const windows = parseRateLimitInfo({
      unifiedWindows: {
        five_hour: { utilization: 0.42, resetsAt: 1797553200, status: "allowed" },
        bad: { utilization: "x" },
        seven_day: { utilization: 1.7 },
      },
    });
    expect(windows).toEqual([
      {
        type: "five_hour",
        utilization: 42,
        resetsAt: "2026-12-18T00:20:00.000Z",
        status: "allowed",
      },
      { type: "seven_day", utilization: 100, resetsAt: null, status: null },
    ]);
  });
  it("rounds to one decimal", () => {
    expect(
      parseRateLimitInfo({ unifiedWindows: { a: { utilization: 0.42 } } })[0]?.utilization,
    ).toBe(42);
    expect(
      parseRateLimitInfo({ unifiedWindows: { a: { utilization: 0.4213 } } })[0]?.utilization,
    ).toBe(42.1);
  });
  it("falls back to the top-level fields", () => {
    expect(
      parseRateLimitInfo({ rateLimitType: "seven_day", utilization: 0.5, resetsAt: 1797553200 }),
    ).toEqual([
      {
        type: "seven_day",
        utilization: 50,
        resetsAt: "2026-12-18T00:20:00.000Z",
        status: null,
      },
    ]);
  });
  it("yields nothing for malformed input", () => {
    expect(parseRateLimitInfo(null)).toEqual([]);
    expect(parseRateLimitInfo("x")).toEqual([]);
    expect(parseRateLimitInfo({ unifiedWindows: [] })).toEqual([]);
    expect(parseRateLimitInfo({ rateLimitType: "five_hour" })).toEqual([]);
  });
  it("the frame is part of the host union", () => {
    expect(
      HostToCoreFrame.safeParse({
        t: "rate_limit",
        windows: [{ type: "five_hour", utilization: 1, resetsAt: null, status: null }],
        at: "2026-12-17T10:00:00.000Z",
      }).success,
    ).toBe(true);
  });
});
