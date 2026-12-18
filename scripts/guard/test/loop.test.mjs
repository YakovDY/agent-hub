import { afterEach, describe, expect, it } from "vitest";
import { five, HOUR, MIN, makeRig, START, week } from "./support/rig.mjs";

const rigs = [];
async function rigOf(options) {
  const rig = await makeRig(options);
  rigs.push(rig);
  return rig;
}
afterEach(async () => {
  while (rigs.length) await rigs.pop().dispose();
});

const commands = (rig, name) => rig.server.calls.filter((c) => c.name === name);
const wrapUps = (rig) =>
  rig.server.calls.filter((c) => String(c.body.text ?? "").includes("A stop condition is met"));

describe("waking at every reset", () => {
  it("continues an asleep session at reset + 60 s, then messages it at the next reset", async () => {
    const R1 = START + 60 * MIN;
    const R2 = R1 + 120 * MIN;
    const rig = await rigOf({
      sessions: [{ id: "s1", state: "asleep" }],
      usage: { five_hour: five(1, R1, "rejected"), seven_day: week(0.1) },
    });
    // Reset 1: the window is fresh; the agent works for 30 minutes, then hits the limit again.
    rig.at(R1, () => rig.setUsage({ five_hour: five(0.02, R1 + 5 * HOUR) }));
    rig.at(R1 + 30 * MIN, () => {
      rig.server.setSession("s1", { state: "idle", live: true });
      rig.setUsage({ five_hour: five(1, R2, "rejected") });
    });
    rig.at(R2, () => rig.setUsage({ five_hour: five(0.02, R2 + 5 * HOUR) }));
    rig.at(R2 + 10 * MIN, () => rig.home.addMarker("done", "s1"));

    const result = await rig.run();

    expect(result.code).toBe("all_done");
    const calls = rig.server.calls;
    expect(calls.map((c) => c.name)).toEqual(["sessions.continue", "sessions.sendMessage"]);
    expect(calls[0].at).toBeGreaterThanOrEqual(R1 + MIN);
    expect(calls[0].at).toBeLessThan(R1 + MIN + 40_000);
    expect(calls[1].at).toBeGreaterThanOrEqual(R2 + MIN);
    expect(calls[1].at).toBeLessThan(R2 + MIN + 40_000);
    expect(calls[0].body.takeOver).toBeUndefined();
    expect(calls[0].body.text).toContain("automatic wake-up");
    expect(calls[0].body.text).toContain("docs/pause-status.md");
    expect(calls[0].body.text).toContain("done --session s1");
    // No probe between the first sample and the reset: the limit was known to be exhausted.
    expect(rig.probes.filter((t) => t > START && t < R1 + MIN)).toEqual([]);
  });

  it("wakes only the sessions that are not working or waiting, each by its own route", async () => {
    const R = START + 30 * MIN;
    const rig = await rigOf({
      sessions: [
        { id: "work", state: "working" },
        { id: "wait", state: "waiting" },
        { id: "idle", state: "idle" },
        { id: "asleep", state: "asleep" },
        { id: "ended", state: "ended" },
      ],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    rig.at(R + 10 * MIN, () => {
      for (const id of ["work", "wait", "idle", "asleep", "ended"]) rig.home.addMarker("done", id);
    });
    await rig.run();
    const by = (n) =>
      commands(rig, n)
        .map((c) => c.body.sessionId)
        .sort();
    expect(by("sessions.sendMessage")).toEqual(["idle"]);
    expect(by("sessions.continue")).toEqual(["asleep", "ended"]);
  });

  it("passes permissionMode to continue only when given", async () => {
    const R = START + 10 * MIN;
    const make = async (permissionMode) => {
      const rig = await rigOf({
        cfg: { permissionMode },
        sessions: [{ id: "a", state: "asleep" }],
        usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
      });
      rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
      rig.at(R + 5 * MIN, () => rig.home.addMarker("done", "a"));
      await rig.run();
      return commands(rig, "sessions.continue")[0].body;
    };
    expect((await make(null)).permissionMode).toBeUndefined();
    expect((await make("plan")).permissionMode).toBe("plan");
  });

  it("confirms the reset by probing again; a still-rejected window waits for the next reset", async () => {
    const R = START + 30 * MIN;
    const R2 = R + 40 * MIN;
    const rig = await rigOf({
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    // At the first reset the account is still rejected, with a later reset time.
    rig.at(R, () => rig.setUsage({ five_hour: five(1, R2, "rejected") }));
    rig.at(R2, () => rig.setUsage({ five_hour: five(0.01, R2 + 5 * HOUR) }));
    rig.at(R2 + 5 * MIN, () => rig.home.addMarker("done", "a"));
    await rig.run();
    const calls = commands(rig, "sessions.continue");
    expect(calls).toHaveLength(1);
    expect(calls[0].at).toBeGreaterThanOrEqual(R2 + MIN);
  });
});

describe("stop conditions", () => {
  async function stops(options, setup = () => {}) {
    const rig = await rigOf({
      sessions: [
        { id: "live", state: "idle" },
        { id: "asleep", state: "asleep" },
      ],
      ...options,
      cfg: { stallMinutes: 600, ...options.cfg },
    });
    setup(rig);
    const result = await rig.run();
    return { rig, result };
  }

  it("deadline: wraps up live sessions only, continues none, writes STOP, notifies", async () => {
    const { rig, result } = await stops({ cfg: { until: START + 30 * MIN } });
    expect(result.code).toBe("deadline");
    expect(rig.home.readJson("STOP")).toMatchObject({ code: "deadline" });
    expect(wrapUps(rig).map((c) => c.body.sessionId)).toEqual(["live"]);
    expect(commands(rig, "sessions.continue")).toEqual([]);
    expect(rig.notes.join("\n")).toContain("Guard stopped");
    expect(rig.clock.now()).toBeGreaterThanOrEqual(START + 30 * MIN);
    expect(rig.clock.now()).toBeLessThan(START + 31 * MIN);
  });

  it("weekly cap", async () => {
    const { result } = await stops({
      cfg: { weeklyCap: 0.4 },
      usage: { five_hour: five(0.1, START + 4 * HOUR), seven_day: week(0.41) },
    });
    expect(result.code).toBe("weekly_cap");
  });

  it("weekly limit exhausted", async () => {
    const { result } = await stops({
      usage: {
        five_hour: five(0.1, START + 4 * HOUR),
        seven_day: week(1, START + 50 * HOUR, "rejected"),
      },
    });
    expect(result.code).toBe("weekly_exhausted");
  });

  it("a five-hour limit that resets after the deadline", async () => {
    const { result } = await stops({
      cfg: { until: START + 2 * HOUR },
      usage: { five_hour: five(1, START + 3 * HOUR, "rejected"), seven_day: week(0.1) },
    });
    expect(result.code).toBe("limit_after_deadline");
  });

  it("session floor: stops when the window resets after the deadline with the floor or less left", async () => {
    const options = (utilization) => ({
      cfg: { until: START + 2 * HOUR, sessionFloor: 0.3 },
      usage: { five_hour: five(utilization, START + 3 * HOUR), seven_day: week(0.1) },
    });
    expect((await stops(options(0.75))).result.code).toBe("session_floor");
    // 40% left is above the floor: the run goes on until the deadline.
    expect((await stops(options(0.6))).result.code).toBe("deadline");
  });

  it("max wakes: the wake that would pass the limit is not sent", async () => {
    const R = START + 20 * MIN;
    const rig = await rigOf({
      cfg: { maxWakes: 2 },
      sessions: ["a", "b", "c"].map((id) => ({ id, state: "asleep" })),
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    const result = await rig.run();
    expect(result.code).toBe("max_wakes");
    expect(commands(rig, "sessions.continue")).toHaveLength(2);
    expect(rig.home.readJson("STOP").code).toBe("max_wakes");
    // The two continued sessions are live and get the wrap-up; the third stays asleep.
    expect(wrapUps(rig)).toHaveLength(2);
  });

  it("stop-when command", async () => {
    const { rig, result } = await stops({}, (r) => {
      r.cfg.stopWhen = ["test -f done"];
      r.at(START + 10 * MIN, () => {
        r.stopWhenHit = { index: 0, command: "test -f done" };
      });
    });
    expect(result.code).toBe("stop_when");
    expect(result.reason).toContain("test -f done");
    expect(rig.clock.now()).toBeLessThan(START + 13 * MIN);
  });

  it("a manual stop request", async () => {
    const { result, rig } = await stops({}, (r) =>
      r.at(START + 5 * MIN, () => r.home.addMarker("stop")),
    );
    expect(result.code).toBe("manual");
    expect(wrapUps(rig)).toHaveLength(1);
  });

  it("a stop condition that turns true between the reset and the wake: nothing is woken", async () => {
    const R = START + 20 * MIN;
    const rig = await rigOf({
      cfg: { stopWhen: ["x"] },
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    // The tick's own check finds nothing; only the check right before the wake finds it.
    let armed = false;
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    rig.stopWhenHit = () => {
      if (!armed && rig.clock.now() >= R) {
        armed = true;
        return null;
      }
      return armed ? { index: 0, command: "x" } : null;
    };
    const result = await rig.run();
    expect(result.code).toBe("stop_when");
    expect(rig.server.wakes()).toEqual([]);
    expect(commands(rig, "sessions.continue")).toEqual([]);
  });

  it("the deadline passing during the reset probe stops before the wake", async () => {
    const R = START + 20 * MIN;
    const rig = await rigOf({
      cfg: { until: R + MIN + 5000, stallMinutes: 600 },
      probeCost: 10_000,
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    const result = await rig.run();
    expect(result.code).toBe("deadline");
    expect(commands(rig, "sessions.continue")).toEqual([]);
  });
});

describe("unknown usage", () => {
  it("never permits a wake and never stops the run on its own", async () => {
    const rig = await rigOf({
      cfg: { weeklyCap: 0.4, until: START + 3 * HOUR },
      sessions: [{ id: "a", state: "idle" }],
    });
    rig.probeFails = true;
    const result = await rig.run();
    expect(result.code).toBe("deadline");
    expect(rig.server.wakes()).toEqual([]);
    expect(rig.probes.length).toBeGreaterThan(10);
  });

  it("keeps the last good sample but stops waking once it is over 30 minutes old", async () => {
    const rig = await rigOf({
      cfg: { until: START + 3 * HOUR },
      sessions: [{ id: "a", state: "idle" }],
    });
    rig.at(START + MIN, () => {
      rig.probeFails = true;
    });
    await rig.run();
    const wakes = rig.server.wakes();
    expect(wakes).toHaveLength(1);
    expect(wakes[0].at - START).toBeLessThan(31 * MIN);
  });
});

describe("stall wakes", () => {
  it("wake with growing gaps, then give up after three wakes with no activity and notify", async () => {
    const rig = await rigOf({
      cfg: { until: START + 10 * HOUR },
      sessions: [{ id: "a", state: "idle" }],
    });
    const result = await rig.run();
    const times = rig.server.wakes().map((c) => (c.at - START) / MIN);
    expect(times).toHaveLength(3);
    expect(times[0]).toBeGreaterThanOrEqual(15);
    expect(times[0]).toBeLessThan(16);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(30);
    expect(times[1] - times[0]).toBeLessThan(31);
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(60);
    expect(times[2] - times[1]).toBeLessThan(61);
    expect(rig.notes.some((n) => n.includes("stopped waking it"))).toBe(true);
    expect(result.code).toBe("all_done");
  });

  it("keep the base cadence while the session reacts, and never give up", async () => {
    const rig = await rigOf({
      cfg: { until: START + 3 * HOUR },
      sessions: [{ id: "a", state: "idle" }],
    });
    rig.server.onAccepted = (_name, body) => {
      rig.server.setSession(body.sessionId, { state: "working", live: true });
      rig.at(rig.clock.now() + 2 * MIN, () =>
        rig.server.setSession(body.sessionId, { state: "idle", live: true }),
      );
    };
    const result = await rig.run();
    expect(result.code).toBe("deadline");
    expect(rig.server.wakes().length).toBeGreaterThanOrEqual(8);
  });

  it("does not stall-wake while the limit is exhausted", async () => {
    const R = START + 2 * HOUR;
    const rig = await rigOf({
      cfg: { until: START + 6 * HOUR },
      sessions: [{ id: "a", state: "idle" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    await rig.run();
    const first = rig.server.wakes()[0];
    expect(first.at).toBeGreaterThanOrEqual(R + MIN);
  });
});

describe("failures", () => {
  it("retries a wake while the hub is down, notifies once, and wakes when it is back", async () => {
    const R = START + 20 * MIN;
    const rig = await rigOf({
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.at(R - MIN, () => {
      rig.server.down = true;
    });
    rig.at(R + 6 * MIN, () => {
      rig.server.down = false;
    });
    rig.at(R + 20 * MIN, () => rig.home.addMarker("done", "a"));
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    await rig.run();
    expect(rig.notes.filter((n) => n.includes("cannot reach the hub"))).toHaveLength(1);
    const calls = commands(rig, "sessions.continue");
    expect(calls).toHaveLength(1);
    expect(calls[0].at).toBeGreaterThanOrEqual(R + 6 * MIN);
    expect(rig.log()).toContain("hub_back");
  });

  it("logs the API's code for a refused wake, backs off, and notifies after repeated failures", async () => {
    const R = START + 10 * MIN;
    const rig = await rigOf({
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    let refusals = 0;
    rig.server.refuse = () => (refusals++ < 3 ? { status: 409, code: "channel_busy" } : undefined);
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    rig.at(R + 15 * MIN, () => rig.home.addMarker("done", "a"));
    await rig.run();
    const calls = commands(rig, "sessions.continue");
    expect(calls).toHaveLength(4);
    expect(rig.log().match(/wake_failed .*code=channel_busy/g)).toHaveLength(3);
    expect(rig.notes.filter((n) => n.includes("could not wake"))).toHaveLength(1);
    expect(calls[2].at - calls[1].at).toBeGreaterThan(calls[1].at - calls[0].at);
    expect(rig.log()).not.toContain("automatic wake-up");
  });

  it("signs in again after the token expires or the core forgets it", async () => {
    const R = START + 20 * MIN;
    const R2 = R + 2 * HOUR;
    const rig = await rigOf({
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.at(R - 5 * MIN, () => rig.server.expireTokens());
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    rig.at(R + 30 * MIN, () => {
      rig.server.setSession("a", { state: "idle" });
      rig.setUsage({ five_hour: five(1, R2, "rejected") });
    });
    rig.at(R2 - MIN, () => rig.server.forgetTokens()); // a core restart
    rig.at(R2, () => rig.setUsage({ five_hour: five(0.01, R2 + 5 * HOUR) }));
    rig.at(R2 + 10 * MIN, () => rig.home.addMarker("done", "a"));
    await rig.run();
    expect(rig.server.calls.map((c) => c.name)).toEqual([
      "sessions.continue",
      "sessions.sendMessage",
    ]);
    expect(rig.server.signIns).toBeGreaterThanOrEqual(3);
  });

  it("stops when the hub no longer knows the device", async () => {
    const rig = await rigOf({ sessions: [{ id: "a", state: "idle" }] });
    rig.at(START + 5 * MIN, () => {
      rig.server.forgetDevices();
      rig.server.forgetTokens();
    });
    const result = await rig.run();
    expect(result.code).toBe("device_revoked");
  });
});

describe("done and add-session", () => {
  it("done stops the wakes for that session; the guard exits when none is left", async () => {
    const R = START + 20 * MIN;
    const rig = await rigOf({
      sessions: [
        { id: "a", state: "asleep" },
        { id: "b", state: "asleep" },
      ],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.home.addMarker("done", "a");
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    rig.at(R + 5 * MIN, () => rig.home.addMarker("done", "b"));
    const result = await rig.run();
    expect(commands(rig, "sessions.continue").map((c) => c.body.sessionId)).toEqual(["b"]);
    expect(result.code).toBe("all_done");
    expect(wrapUps(rig)).toEqual([]);
    expect(rig.home.readJson("STOP").code).toBe("all_done");
  });

  it("add-session brings another session under the guard", async () => {
    const R = START + 20 * MIN;
    const rig = await rigOf({
      sessions: [
        { id: "a", state: "asleep" },
        { id: "late", state: "asleep" },
      ],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.cfg.sessions = ["a"];
    rig.at(START + MIN, () => rig.home.addMarker("add", "late"));
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    rig.at(R + 5 * MIN, () => {
      rig.home.addMarker("done", "a");
      rig.home.addMarker("done", "late");
    });
    await rig.run();
    expect(
      commands(rig, "sessions.continue")
        .map((c) => c.body.sessionId)
        .sort(),
    ).toEqual(["a", "late"]);
  });
});

describe("logs", () => {
  it("hold ids, codes and times, never the wake text", async () => {
    const R = START + 10 * MIN;
    const rig = await rigOf({
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    rig.at(R + 5 * MIN, () => rig.home.addMarker("done", "a"));
    await rig.run();
    const log = rig.log();
    expect(log).toContain("wake session=a kind=continue");
    expect(log).not.toContain("pause-status");
    expect(log).not.toMatch(/tok_|privateKey/);
  });
});
