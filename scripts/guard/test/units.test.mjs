import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HubClient, pairDevice } from "../lib/hub.mjs";
import { wakeText, wrapUpText } from "../lib/messages.mjs";
import { evaluateStops, maxWakesReached, usageAllowsWake, verdictOf } from "../lib/policy.mjs";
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
    expect(verdictOf({ nowMs: now, cfg: { until: cfg.until }, sample: null }).verdict).toBe(
      "CONTINUE",
    );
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

describe("review fixes (units)", () => {
  it("H3: the process start time reads the same in any locale and time zone", () => {
    const read = (env) => {
      const saved = { LC_ALL: process.env.LC_ALL, TZ: process.env.TZ };
      Object.assign(process.env, env);
      try {
        return processStart(process.pid);
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    };
    const a = read({ LC_ALL: "uk_UA.UTF-8", TZ: "Asia/Tokyo" });
    const b = read({ LC_ALL: "C.UTF-8", TZ: "America/New_York" });
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  it("L4: an unreadable lock is not free while a guard process is alive", () => {
    const home = new GuardHome(tmp());
    writeFileSync(home.path("lock"), "{ not json");
    expect(home.lockHolder(defaultAlive, () => [])).toBeNull();
    expect(home.lockHolder(defaultAlive, () => [process.pid])).toBeNull(); // only ourselves
    expect(home.lockHolder(defaultAlive, () => [4242])).toEqual({ pid: 4242, unreadable: true });
    expect(home.acquireLock({ scan: () => [4242] })).toBeNull();
    expect(home.acquireLock({ scan: () => [] })).not.toBeNull();
  });

  it("a rejected event without unifiedWindows is read as an exhausted window", () => {
    const five = parseProbeOutput(
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1234 },
      }),
    );
    expect(five.five_hour).toEqual({ utilization: 1, resets_at: 1234, status: "rejected" });
    expect(normalizeSample(five, 0).five).toMatchObject({ exhausted: true, resetsAtMs: 1_234_000 });
    const week = parseProbeOutput(
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: 99 },
      }),
    );
    expect(week.seven_day.status).toBe("rejected");
    // An allowed event without windows says nothing: still no sample.
    expect(
      parseProbeOutput(
        JSON.stringify({
          type: "rate_limit_event",
          rate_limit_info: { status: "allowed", rateLimitType: "five_hour", resetsAt: 5 },
        }),
      ),
    ).toBeNull();
  });

  it("M1: max wakes does not stop the run by itself", () => {
    expect(
      evaluateStops({ nowMs: 1, cfg: { maxWakes: 2, until: 10 }, sample: null, wakes: 2 }),
    ).toBeNull();
    expect(maxWakesReached({ maxWakes: 2 }, 2)).toBe(true);
    expect(maxWakesReached({ maxWakes: 2 }, 1)).toBe(false);
    expect(maxWakesReached({}, 99)).toBe(false);
  });

  it("H4: with a weekly cap or floor, an old sample pauses the run", () => {
    const now = 1_000_000_000_000;
    const old = normalizeSample(
      {
        five_hour: { utilization: 0.1, resets_at: (now + 3_600_000) / 1000, status: "allowed" },
        seven_day: { utilization: 0.1, resets_at: (now + 9e8) / 1000, status: "allowed" },
      },
      now - 31 * 60_000,
    );
    expect(verdictOf({ nowMs: now, cfg: { weeklyCap: 0.4 }, sample: old })).toMatchObject({
      verdict: "PAUSE",
      code: "usage_unknown",
    });
    expect(verdictOf({ nowMs: now, cfg: { weeklyCap: 0.4 }, sample: null }).verdict).toBe("PAUSE");
    expect(verdictOf({ nowMs: now, cfg: { until: now + 1e9 }, sample: old }).verdict).toBe(
      "CONTINUE",
    );
  });

  it("L3: a weekly limit that resets before the deadline pauses, unless a cap was asked for", () => {
    const now = 1_000_000_000_000;
    const week = normalizeSample(
      {
        five_hour: { utilization: 0.1, resets_at: (now + 3_600_000) / 1000, status: "allowed" },
        seven_day: { utilization: 1, resets_at: (now + 7_200_000) / 1000, status: "rejected" },
      },
      now,
    );
    const until = now + 10 * 3_600_000;
    expect(evaluateStops({ nowMs: now, cfg: { until }, sample: week })).toBeNull();
    expect(verdictOf({ nowMs: now, cfg: { until }, sample: week }).verdict).toBe("PAUSE");
    expect(usageAllowsWake({ sample: week, nowMs: now, cfg: { until } }).ok).toBe(false);
    expect(evaluateStops({ nowMs: now, cfg: { until, weeklyCap: 0.5 }, sample: week }).code).toBe(
      "weekly_exhausted",
    );
    expect(evaluateStops({ nowMs: now, cfg: { until: now + 3_600_000 }, sample: week }).code).toBe(
      "weekly_exhausted",
    );
    expect(evaluateStops({ nowMs: now, cfg: { maxWakes: 3 }, sample: week }).code).toBe(
      "weekly_exhausted",
    );
  });

  it("hub client: a 200 with a cut-off body counts as unreachable", async () => {
    const hub = await startFakeHub();
    try {
      const device = await pairDevice({ baseUrl: hub.baseUrl, code: hub.code, name: "g" });
      const client = new HubClient({ baseUrl: hub.baseUrl, device });
      hub.badBody = true;
      expect(await client.snapshot()).toMatchObject({ ok: false, code: "hub_unreachable" });
      expect(await client.signIn()).toMatchObject({ ok: false, code: "hub_unreachable" });
    } finally {
      await hub.close();
    }
  });
});

describe("second review: markers", () => {
  it("4: a marker that cannot be decoded is dropped; one that cannot be removed is reported once and then ignored", async () => {
    const { chmodSync, writeFileSync: write, readdirSync } = await import("node:fs");
    const home = new GuardHome(tmp());
    write(home.path("control", "done-%E0%A4%A"), "");
    write(home.path("control", "done-ok"), "");
    expect(home.takeMarkers()).toEqual([{ kind: "done", sessionId: "ok" }]);
    expect(readdirSync(home.path("control"))).toEqual([]);

    write(home.path("control", "stop"), "");
    chmodSync(home.path("control"), 0o500); // files cannot be unlinked
    try {
      expect(home.takeMarkers()).toEqual([{ kind: "stop", sessionId: null }]);
      expect(home.takeMarkers()).toEqual([]);
      expect(home.hasMarkers()).toBe(false); // a stuck marker must not cut sleeps short forever
    } finally {
      chmodSync(home.path("control"), 0o700);
    }
  });
});
