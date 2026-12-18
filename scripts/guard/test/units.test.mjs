import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HubClient, pairDevice } from "../lib/hub.mjs";
import { wakeText, wrapUpText } from "../lib/messages.mjs";
import { evaluateStops, usageAllowsWake, verdictOf } from "../lib/policy.mjs";
import { defaultAlive, GuardHome, processStart } from "../lib/state.mjs";
import { normalizeSample, parseProbeOutput } from "../lib/usage.mjs";
import { commandId, parseFraction, parseLocalTime } from "../lib/util.mjs";
import { startFakeHub } from "./support/fake-hub.mjs";

const dirs = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "guard-unit-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

describe("util", () => {
  it("parses percentages and refuses ambiguous ones", () => {
    expect(parseFraction("40%", "x")).toBe(0.4);
    expect(parseFraction("0.3", "x")).toBe(0.3);
    expect(() => parseFraction("40", "x")).toThrow();
    expect(() => parseFraction("0%", "x")).toThrow();
    expect(() => parseFraction("150%", "x")).toThrow();
  });
  it("parses local times and refuses rolled-over dates", () => {
    expect(new Date(parseLocalTime("2026-12-19 09:00", "x")).getHours()).toBe(9);
    expect(() => parseLocalTime("2026-02-30 09:00", "x")).toThrow();
    expect(() => parseLocalTime("2026-12-19", "x")).toThrow();
  });
  it("makes ids the hub accepts", () => {
    expect(commandId()).toMatch(/^cmd_[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});

describe("usage parsing", () => {
  const event = {
    type: "rate_limit_event",
    rate_limit_info: {
      unifiedWindows: {
        five_hour: { utilization: 0.4, resetsAt: 1000, status: "allowed" },
        seven_day: { utilization: 1, resetsAt: 2000, status: "rejected" },
      },
    },
  };
  it("reads the rate_limit_event from stream-json output", () => {
    const sample = parseProbeOutput(
      `noise\n${JSON.stringify({ type: "system" })}\n${JSON.stringify(event)}\n`,
    );
    expect(sample.five_hour).toEqual({ utilization: 0.4, resets_at: 1000, status: "allowed" });
    expect(parseProbeOutput("garbage")).toBeNull();
  });
  it("normalizes: seconds to ms, rejected or full means exhausted, missing utilization is unknown", () => {
    const n = normalizeSample(parseProbeOutput(JSON.stringify(event)), 5);
    expect(n.five).toMatchObject({ resetsAtMs: 1_000_000, exhausted: false });
    expect(n.week.exhausted).toBe(true);
    expect(normalizeSample({ five_hour: { status: "allowed" } }, 5).five).toBeNull();
    expect(
      normalizeSample({ five_hour: { utilization: 1, status: "allowed", resets_at: 1 } }, 5).five
        .exhausted,
    ).toBe(true);
  });
});

describe("policy", () => {
  const now = 1_000_000_000_000;
  const cfg = {
    until: now + 3_600_000,
    weeklyCap: 0.4,
    sessionFloor: 0.3,
    maxWakes: 3,
    stopWhen: [],
  };
  const sample = (f, w) => normalizeSample({ five_hour: f, seven_day: w }, now);
  const ok5 = { utilization: 0.2, resets_at: (now + 1_800_000) / 1000, status: "allowed" };
  const ok7 = { utilization: 0.1, resets_at: (now + 9e8) / 1000, status: "allowed" };

  it("holds nothing when everything is fine, and an unknown sample never stops or permits", () => {
    expect(evaluateStops({ nowMs: now, cfg, sample: sample(ok5, ok7), wakes: 0 })).toBeNull();
    expect(evaluateStops({ nowMs: now, cfg, sample: null, wakes: 0 })).toBeNull();
    expect(usageAllowsWake({ sample: null, nowMs: now, cfg }).ok).toBe(false);
    expect(usageAllowsWake({ sample: sample(ok5, null), nowMs: now, cfg }).why).toBe(
      "usage_incomplete",
    );
    expect(usageAllowsWake({ sample: sample(ok5, ok7), nowMs: now + 31 * 60_000, cfg }).why).toBe(
      "usage_unknown_30m",
    );
    expect(usageAllowsWake({ sample: sample(ok5, ok7), nowMs: now + 5 * 60_000, cfg }).ok).toBe(
      true,
    );
  });
  it("names each condition", () => {
    const code = (over) =>
      evaluateStops({
        nowMs: now,
        cfg: { ...cfg, ...over.cfg },
        sample: over.sample ?? sample(ok5, ok7),
        wakes: over.wakes ?? 0,
        ...over.rest,
      })?.code;
    expect(code({ cfg: {}, rest: { manual: true } })).toBe("manual");
    expect(code({ cfg: { until: now } })).toBe("deadline");
    expect(code({ cfg: {}, wakes: 3 })).toBe("max_wakes");
    expect(code({ cfg: {}, sample: sample(ok5, { ...ok7, utilization: 0.4 }) })).toBe("weekly_cap");
    expect(code({ cfg: {}, sample: sample(ok5, { ...ok7, status: "rejected" }) })).toBe(
      "weekly_exhausted",
    );
    expect(code({ cfg: {}, rest: { stopWhenHit: { index: 0, command: "x" } } })).toBe("stop_when");
    // Resets after the deadline with 25% left (floor 30%).
    const late = { utilization: 0.75, resets_at: (now + 7_200_000) / 1000, status: "allowed" };
    expect(code({ cfg: {}, sample: sample(late, ok7) })).toBe("session_floor");
    expect(code({ cfg: { sessionFloor: 0.2 }, sample: sample(late, ok7) })).toBeUndefined();
  });
  it("a sample whose reset has passed does not stop the run", () => {
    const old = { utilization: 1, resets_at: (now - 1000) / 1000, status: "rejected" };
    expect(evaluateStops({ nowMs: now, cfg, sample: sample(old, ok7), wakes: 0 })).toBeNull();
  });
  it("verdicts: PAUSE while the limit is exhausted before the deadline", () => {
    const rejected = { utilization: 1, resets_at: (now + 600_000) / 1000, status: "rejected" };
    expect(verdictOf({ nowMs: now, cfg, sample: sample(rejected, ok7), wakes: 0 }).verdict).toBe(
      "PAUSE",
    );
    expect(verdictOf({ nowMs: now, cfg, sample: null, wakes: 0 }).verdict).toBe("CONTINUE");
  });
});

describe("messages", () => {
  it("wake text: from the guard, why, conditions, what to do, done", () => {
    const text = wakeText({
      reason: "limit_reset",
      cfg: { until: 1_800_000_000_000, weeklyCap: 0.4, stopWhen: ["test -f x"] },
      sessionId: "abc",
      guardPath: "/g/guard.mjs",
      extra: "Also be nice.",
    });
    for (const part of [
      "session guard",
      "five-hour usage window has reset",
      "weekly usage cap 40%",
      "test -f x",
      "docs/pause-status.md",
      "relaunch or resume",
      "done --session abc",
      "Also be nice.",
    ]) {
      expect(text).toContain(part);
    }
    expect(wrapUpText({ reason: "deadline reached" })).toContain("do not start anything new");
  });
});

describe("single instance lock", () => {
  it("a second instance is refused; a dead owner's lock and a reused pid are taken over", () => {
    const home = new GuardHome(tmp());
    expect(home.acquireLock()).not.toBeNull();
    expect(home.acquireLock()).toBeNull();
    home.releaseLock();
    // A lock whose pid is alive but started at another time: the pid was reused.
    writeFileSync(
      home.path("lock"),
      JSON.stringify({ pid: process.pid, start: "Mon Jan  1 00:00:00 2001" }),
    );
    expect(home.lockHolder()).toBeNull();
    expect(home.acquireLock()).not.toBeNull();
    home.releaseLock();
    // A dead pid.
    writeFileSync(
      home.path("lock"),
      JSON.stringify({ pid: 2 ** 22 + 12345, start: processStart(process.pid) }),
    );
    expect(defaultAlive(home.readJson("lock"))).toBe(false);
    expect(home.acquireLock()).not.toBeNull();
  });
  it("the state dir is private", async () => {
    const home = new GuardHome(join(tmp(), "state"));
    const { statSync } = await import("node:fs");
    expect(statSync(home.dir).mode & 0o777).toBe(0o700);
  });
});

describe("hub client", () => {
  it("pairs once, signs in with its own key, and signs in again when the token is old", async () => {
    let clock = Date.now();
    const hub = await startFakeHub({ now: () => clock });
    try {
      hub.tokenTtlMs = 10 * 60_000;
      await expect(pairDevice({ baseUrl: hub.baseUrl, code: "WRONG", name: "g" })).rejects.toThrow(
        /pairing_code_invalid/,
      );
      const device = await pairDevice({ baseUrl: hub.baseUrl, code: hub.code, name: "g" });
      const client = new HubClient({ baseUrl: hub.baseUrl, device, now: () => clock });
      expect((await client.snapshot()).ok).toBe(true);
      expect(hub.signIns).toBe(1);
      clock += 11 * 60_000;
      expect((await client.snapshot()).ok).toBe(true);
      expect(hub.signIns).toBe(2);
      hub.down = true;
      expect(await client.snapshot()).toMatchObject({ ok: false, code: "hub_unreachable" });
    } finally {
      hub.down = false;
      await hub.close();
    }
  });
});
