import { chmodSync } from "node:fs";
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
      cfg: { stallMinutes: 600 },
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
    // Both wakes are limit resets, not stall wakes that happened to be pending.
    for (const c of calls) expect(c.body.text).toContain("usage window has reset");
    expect(rig.log().match(/reason=limit_reset/g)).toHaveLength(2);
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

  it("max wakes: wake N+1 is not sent, and the run ends only once the woken sessions are quiet", async () => {
    const R = START + 20 * MIN;
    const rig = await rigOf({
      cfg: { maxWakes: 2, stallMinutes: 600 },
      sessions: ["a", "b", "c"].map((id) => ({ id, state: "asleep" })),
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    // The two woken sessions work for an hour, then go idle.
    const idleAt = R + 60 * MIN;
    rig.at(idleAt, () => {
      for (const id of ["a", "b"]) rig.server.setSession(id, { state: "idle" });
    });
    const result = await rig.run();
    expect(result.code).toBe("max_wakes");
    // Not seconds after the wake: only after the sessions went quiet.
    expect(rig.clock.now()).toBeGreaterThanOrEqual(idleAt);
    expect(commands(rig, "sessions.continue")).toHaveLength(2);
    expect(rig.log().match(/max_wakes_reached/g)).toHaveLength(1);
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

  it("a stop condition that turns true during the pre-wake probe stops inside wake(), not at the tick", async () => {
    const R = START + 20 * MIN;
    const rig = await rigOf({
      cfg: { stopWhen: ["x"], stallMinutes: 600 },
      // The tick's own stop-when check is throttled away: only the check inside wake() can see it.
      timing: { stopWhenIntervalMs: 1e12 },
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    let armed = false;
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    rig.onProbe = () => {
      if (rig.clock.now() >= R) armed = true;
    };
    rig.stopWhenHit = () => (armed ? { index: 0, command: "x" } : null);
    const result = await rig.run();
    expect(result.code).toBe("stop_when");
    expect(rig.server.wakes()).toEqual([]);
    expect(commands(rig, "sessions.continue")).toEqual([]);
    expect(rig.stopWhenCalls).toBe(2);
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
    expect(rig.notes.filter((n) => n.includes("no more stall wakes"))).toHaveLength(1);
    // Giving up never ends a run that has a deadline, however long it lasts.
    expect(result.code).toBe("deadline");
    expect(rig.notes.some((n) => n.includes("given up for 6 hours"))).toBe(false);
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
    rig.server.refuse = () =>
      refusals++ < 3 ? { status: 502, code: "channel_failed" } : undefined;
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    rig.at(R + 15 * MIN, () => rig.home.addMarker("done", "a"));
    await rig.run();
    const calls = commands(rig, "sessions.continue");
    expect(calls).toHaveLength(4);
    expect(rig.log().match(/wake_failed .*code=channel_failed/g)).toHaveLength(3);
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

describe("review fixes", () => {
  const idleWith = (fields) => ({ id: "a", state: "idle", ...fields });
  const wakeReasons = (rig) => rig.log().match(/reason=\w+/g) ?? [];

  describe("H1: background work is not a stall", () => {
    const variants = {
      "waiting_background activity": {
        activity: { kind: "waiting_background", since: new Date(START).toISOString(), tool: null },
      },
      "background tasks": {
        backgroundTasks: [
          {
            id: "b",
            kind: "shell",
            description: "tests",
            since: new Date(START).toISOString(),
            wakeAt: null,
          },
        ],
      },
      "running subagents": { subagentCounts: { running: 1, silent: 0, flagged: 0 } },
    };
    for (const [name, fields] of Object.entries(variants)) {
      it(`no stall wake for ${name}, but a limit reset still wakes`, async () => {
        const R = START + 40 * MIN;
        const rig = await rigOf({
          cfg: { until: START + 55 * MIN },
          sessions: [idleWith(fields)],
          usage: { five_hour: five(0.1, START + 5 * HOUR), seven_day: week(0.1) },
        });
        rig.at(R - 20 * MIN, () => rig.setUsage({ five_hour: five(1, R, "rejected") }));
        rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
        await rig.run();
        expect(wakeReasons(rig)).toEqual(["reason=limit_reset"]);
        expect(rig.server.wakes()[0].at).toBeGreaterThanOrEqual(R + MIN);
      });
    }
  });

  it("H1: a turn end after the wake counts as a reaction, so the session is never given up", async () => {
    const rig = await rigOf({ cfg: { until: START + 3 * HOUR }, sessions: [idleWith({})] });
    const old = new Date(START - HOUR).toISOString();
    rig.server.setSession("a", { lastActivityAt: old });
    rig.server.onAccepted = (_n, body) => {
      rig.at(rig.clock.now() + 90_000, () =>
        rig.server.setSession(body.sessionId, {
          state: "idle",
          lastActivityAt: old,
          unseenTurnEndAt: new Date(rig.clock.now()).toISOString(),
        }),
      );
    };
    const result = await rig.run();
    expect(result.code).toBe("deadline");
    expect(rig.server.wakes().length).toBeGreaterThanOrEqual(8);
    expect(rig.log()).not.toContain("session_given_up");
  });

  it("H1: the third wake gets its reaction window before the session is given up", async () => {
    const rig = await rigOf({ cfg: { until: START + 115 * MIN }, sessions: [idleWith({})] });
    let wakes = 0;
    rig.server.onAccepted = (_n, body) => {
      wakes += 1;
      if (wakes < 3) return;
      // Slower than one 30 s tick, inside the 60 s window.
      rig.at(rig.clock.now() + 45_000, () =>
        rig.server.setSession(body.sessionId, { state: "working" }),
      );
    };
    const result = await rig.run();
    expect(result.code).toBe("deadline");
    expect(wakeReasons(rig)).toHaveLength(3); // the fourth message is the wrap-up
    expect(rig.log()).not.toContain("session_given_up");
  });

  it("H1: give-up silences stall wakes only; the next reset re-arms the session and the guard keeps running", async () => {
    const R = START + 4 * HOUR;
    const rig = await rigOf({ cfg: { until: START + 8 * HOUR }, sessions: [idleWith({})] });
    rig.at(R - 20 * MIN, () => rig.setUsage({ five_hour: five(1, R, "rejected") }));
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    const result = await rig.run();
    expect(result.code).toBe("deadline");
    const reasons = wakeReasons(rig);
    expect(reasons.slice(0, 4)).toEqual([
      "reason=stalled",
      "reason=stalled",
      "reason=stalled",
      "reason=limit_reset",
    ]);
    // Re-armed: the reset wake counts as the first unanswered one, two stall wakes follow, then it
    // is given up again (one note each).
    expect(reasons.slice(4)).toEqual(["reason=stalled", "reason=stalled"]);
    expect(rig.notes.filter((n) => n.includes("no more stall wakes"))).toHaveLength(2);
  });

  describe("H2: an iteration never ends the guard", () => {
    it("a cut-off 200 answer is a hub outage, then the guard recovers and wakes", async () => {
      const R = START + 10 * MIN;
      const rig = await rigOf({
        cfg: { stallMinutes: 600 },
        sessions: [{ id: "a", state: "asleep" }],
        usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
      });
      rig.at(R, () => {
        rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) });
        rig.server.badBody = true;
      });
      rig.at(R + 5 * MIN, () => {
        rig.server.badBody = false;
      });
      rig.at(R + 15 * MIN, () => rig.home.addMarker("done", "a"));
      const result = await rig.run();
      expect(result.code).toBe("all_done");
      expect(rig.log()).toContain("hub_unavailable");
      expect(rig.log()).not.toContain("iteration_failed");
      expect(commands(rig, "sessions.continue")).toHaveLength(1);
      expect(commands(rig, "sessions.continue")[0].at).toBeGreaterThanOrEqual(R + 5 * MIN);
    });

    it("an exception in the loop body is logged and the next tick goes on", async () => {
      const R = START + 10 * MIN;
      const rig = await rigOf({
        cfg: { stallMinutes: 600 },
        sessions: [{ id: "a", state: "asleep" }],
        usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
      });
      rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
      let thrown = 0;
      const original = rig.hub.snapshot.bind(rig.hub);
      rig.hub.snapshot = async () => {
        if (clockIsNearReset(rig, R) && thrown++ < 2) throw new TypeError("boom");
        return original();
      };
      rig.at(R + 15 * MIN, () => rig.home.addMarker("done", "a"));
      const result = await rig.run();
      expect(result.code).toBe("all_done");
      expect(rig.log().match(/iteration_failed/g)).toHaveLength(2);
      expect(commands(rig, "sessions.continue")).toHaveLength(1);
    });

    it("unwritable state files do not stop the wake", async () => {
      const R = START + 10 * MIN;
      const rig = await rigOf({
        cfg: { stallMinutes: 600, until: START + 40 * MIN },
        sessions: [{ id: "a", state: "asleep" }],
        usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
      });
      rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
      rig.at(MIN + START, () => chmodSync(rig.dir, 0o500)); // a full disk, as far as writes go
      const result = await rig.run();
      chmodSync(rig.dir, 0o700);
      expect(result.code).toBe("deadline");
      expect(commands(rig, "sessions.continue")).toHaveLength(1);
    });
  });

  describe("H4: usage that cannot be read", () => {
    it("notifies once after 30 minutes unknown and once when it works again", async () => {
      const rig = await rigOf({
        cfg: { until: START + 3 * HOUR, stallMinutes: 600 },
        sessions: [idleWith({})],
      });
      rig.at(START + MIN, () => {
        rig.probeFails = true;
      });
      rig.at(START + 100 * MIN, () => {
        rig.probeFails = false;
      });
      await rig.run();
      expect(rig.notes.filter((n) => n.includes("cannot read usage"))).toHaveLength(1);
      expect(rig.notes.filter((n) => n.includes("can read usage again"))).toHaveLength(1);
    });
  });

  describe("M1: --max-wakes blocks wake N+1 only", () => {
    it("the run goes on after the last allowed wake", async () => {
      const R = START + 20 * MIN;
      const rig = await rigOf({
        cfg: { maxWakes: 1, stallMinutes: 600, until: START + 2 * HOUR },
        sessions: [{ id: "a", state: "asleep" }],
        usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
      });
      rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
      rig.server.onAccepted = (_n, body) =>
        rig.server.setSession(body.sessionId, { state: "working" });
      const result = await rig.run();
      expect(result.code).toBe("deadline");
      expect(wrapUps(rig).length).toBeLessThanOrEqual(1);
      expect(rig.server.wakes()).toHaveLength(1);
      // Nothing told the woken session to stop before the deadline.
      expect(wrapUps(rig).every((c) => c.at >= START + 2 * HOUR)).toBe(true);
    });
  });

  it("M2: a manual stop skips the --stop-when commands", async () => {
    const rig = await rigOf({
      cfg: { stopWhen: ["x"], stallMinutes: 600 },
      sessions: [idleWith({})],
    });
    rig.at(START + 5 * MIN, () => {
      rig.stopWhenHit = () => {
        throw new Error("stop-when must not run for a manual stop");
      };
      rig.home.addMarker("stop");
    });
    const result = await rig.run();
    expect(result.code).toBe("manual");
    expect(rig.log()).not.toContain("iteration_failed");
  });

  describe("failures: refusals", () => {
    it("422 unsupported is logged with its code and retried", async () => {
      const R = START + 10 * MIN;
      const rig = await rigOf({
        cfg: { stallMinutes: 600 },
        sessions: [{ id: "a", state: "idle" }],
        usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
      });
      let n = 0;
      rig.server.refuse = () => (n++ < 1 ? { status: 422, code: "unsupported" } : undefined);
      rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
      rig.at(R + 10 * MIN, () => rig.home.addMarker("done", "a"));
      await rig.run();
      expect(rig.log()).toMatch(/wake_failed .*code=unsupported/);
      expect(commands(rig, "sessions.sendMessage")).toHaveLength(2);
    });

    it("busy is fine for a stall wake: no failure, no retry, no notification", async () => {
      const rig = await rigOf({
        cfg: { until: START + 40 * MIN },
        sessions: [{ id: "a", state: "idle" }],
      });
      rig.server.refuse = () => ({ status: 409, code: "channel_busy" });
      await rig.run();
      // One per stall interval (15 and 30 minutes), not one per tick.
      expect(rig.server.wakes()).toHaveLength(2);
      expect(rig.log()).toContain("wake_not_needed");
      expect(rig.log()).not.toContain("wake_failed");
      expect(rig.notes.filter((n) => n.includes("could not wake"))).toEqual([]);
    });

    it("busy keeps a limit-reset wake pending, retried after 60 s until the session is active", async () => {
      const R = START + 10 * MIN;
      const rig = await rigOf({
        cfg: { stallMinutes: 600 },
        sessions: [{ id: "a", state: "idle" }],
        usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
      });
      rig.server.refuse = () => ({ status: 409, code: "channel_busy" });
      rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
      rig.at(R + 5 * MIN, () => {
        rig.server.refuse = null;
        rig.server.setSession("a", { state: "working" });
      });
      rig.at(R + 8 * MIN, () => rig.home.addMarker("done", "a"));
      await rig.run();
      const calls = commands(rig, "sessions.sendMessage");
      expect(calls.length).toBeGreaterThanOrEqual(4);
      for (let i = 1; i < calls.length; i += 1)
        expect(calls[i].at - calls[i - 1].at).toBeGreaterThanOrEqual(60_000);
      expect(rig.log()).not.toContain("wake_failed");
      // Once active the wake is dropped, not sent again.
      expect(calls.at(-1).at).toBeLessThan(R + 5 * MIN + 30_000);
    });
  });

  it("L2: a session waiting for the user over 15 minutes is reported once per wait", async () => {
    const rig = await rigOf({
      cfg: { until: START + 2 * HOUR },
      sessions: [{ id: "a", state: "waiting" }],
    });
    rig.at(START + 40 * MIN, () => rig.server.setSession("a", { state: "working" }));
    rig.at(START + 50 * MIN, () => rig.server.setSession("a", { state: "waiting" }));
    rig.at(START + 100 * MIN, () => rig.server.setSession("a", { state: "working" }));
    await rig.run();
    expect(rig.notes.filter((n) => n.includes("waiting for you"))).toHaveLength(2);
    expect(rig.server.wakes()).toEqual([]);
  });

  it("L3: an exhausted weekly limit that resets before the deadline pauses the run, then wakes", async () => {
    const W = START + 3 * HOUR;
    const rig = await rigOf({
      cfg: { until: START + 10 * HOUR, stallMinutes: 600 },
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(0.1, START + 4 * HOUR), seven_day: week(1, W, "rejected") },
    });
    rig.at(W, () => rig.setUsage({ seven_day: week(0.01, W + 7 * 24 * HOUR) }));
    rig.at(W + 10 * MIN, () => rig.home.addMarker("done", "a"));
    const result = await rig.run();
    expect(result.code).toBe("all_done");
    const calls = commands(rig, "sessions.continue");
    expect(calls).toHaveLength(1);
    expect(calls[0].at).toBeGreaterThanOrEqual(W + MIN);
    expect(rig.probes.filter((t) => t > START && t < W + MIN)).toEqual([]);
  });
});

function clockIsNearReset(rig, reset) {
  const t = rig.clock.now();
  return t >= reset && t <= reset + 5 * MIN;
}

describe("second review", () => {
  const idle = (extra = {}) => ({ id: "a", state: "idle", ...extra });
  const tasks = [
    {
      id: "dev",
      kind: "shell",
      description: "dev server",
      since: new Date(START).toISOString(),
      wakeAt: null,
    },
  ];

  it("1: a probe that fails from the due reset on gives one notice after 30 minutes, then the wake and the recovery notice", async () => {
    const R = START + 60 * MIN;
    const rig = await rigOf({
      cfg: { stallMinutes: 600 },
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.at(R - MIN, () => {
      rig.probeFails = true;
    });
    const notices = [];
    rig.at(R + 100 * MIN, () => {
      rig.probeFails = false;
      rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) });
    });
    rig.at(R + 130 * MIN, () => rig.home.addMarker("done", "a"));
    const origNotify = rig.notes.push.bind(rig.notes);
    rig.notes.push = (text) => {
      notices.push([rig.clock.now(), text]);
      return origNotify(text);
    };
    await rig.run();
    const unknown = notices.filter(([, t]) => t.includes("cannot read usage"));
    expect(unknown).toHaveLength(1);
    expect(unknown[0][0]).toBeGreaterThanOrEqual(R + 30 * MIN);
    expect(unknown[0][0]).toBeLessThan(R + 36 * MIN);
    expect(notices.filter(([, t]) => t.includes("can read usage again"))).toHaveLength(1);
    const calls = commands(rig, "sessions.continue");
    expect(calls).toHaveLength(1);
    expect(calls[0].at).toBeGreaterThanOrEqual(R + 100 * MIN);
  });

  it("1: a rejected sample with a past reset does not move the due time either", async () => {
    const R = START + 30 * MIN;
    const rig = await rigOf({
      cfg: { stallMinutes: 600, until: START + 3 * HOUR },
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    // From the reset on the account still says rejected, with a reset in the past.
    rig.at(R, () => rig.setUsage({ five_hour: five(1, R - MIN, "rejected") }));
    await rig.run();
    expect(rig.notes.filter((n) => n.includes("cannot read usage"))).toHaveLength(1);
  });

  it("1: a first rejected sample without a usable reset is not reported as unknown at once", async () => {
    const rig = await rigOf({
      cfg: { stallMinutes: 600, until: START + 2 * HOUR },
      sessions: [{ id: "a", state: "asleep" }],
      usage: { five_hour: five(1, START - MIN, "rejected"), seven_day: week(0.1) },
    });
    rig.at(START + 10 * MIN, () => rig.setUsage({ five_hour: five(0.01, START + 5 * HOUR) }));
    await rig.run();
    expect(rig.notes.filter((n) => n.includes("cannot read usage"))).toEqual([]);
    expect(commands(rig, "sessions.continue")).toHaveLength(1);
  });

  it("2: with the cap reached and a session still working, the run goes on; it ends once all are quiet", async () => {
    const R = START + 10 * MIN;
    const rig = await rigOf({
      cfg: { maxWakes: 1, stallMinutes: 600 },
      sessions: ["a", "b"].map((id) => ({ id, state: "asleep" })),
      usage: { five_hour: five(1, R, "rejected"), seven_day: week(0.1) },
    });
    rig.at(R, () => rig.setUsage({ five_hour: five(0.01, R + 5 * HOUR) }));
    const result = await rig.run();
    // The woken one stays working for good: the run does not end (until the 24 h deadline).
    expect(result.code).toBe("deadline");
    expect(commands(rig, "sessions.continue")).toHaveLength(1);
  });

  it("3: healthy subagents are never woken; stuck background work is, after an hour", async () => {
    const healthy = await rigOf({
      cfg: { until: START + 4 * HOUR },
      sessions: [idle({ subagentCounts: { running: 2, silent: 0, flagged: 0 } })],
    });
    await healthy.run();
    expect(healthy.server.wakes()).toEqual([]);

    const stuck = await rigOf({
      cfg: { until: START + 4 * HOUR },
      sessions: [idle({ backgroundTasks: tasks })],
    });
    await stuck.run();
    const first = stuck.server.wakes()[0];
    expect(first.at - START).toBeGreaterThanOrEqual(75 * MIN);
    expect(first.at - START).toBeLessThan(77 * MIN);

    const silentOnly = await rigOf({
      cfg: { until: START + 3 * HOUR },
      sessions: [idle({ subagentCounts: { running: 1, silent: 1, flagged: 0 } })],
    });
    await silentOnly.run();
    expect(silentOnly.server.wakes()[0].at - START).toBeGreaterThanOrEqual(75 * MIN);

    // Flagged subagents do not count as work at all.
    const flagged = await rigOf({
      cfg: { until: START + 40 * MIN },
      sessions: [idle({ subagentCounts: { running: 1, silent: 0, flagged: 1 } })],
    });
    await flagged.run();
    expect(flagged.server.wakes()[0].at - START).toBeLessThan(17 * MIN);
  });

  it("3: background work that changes keeps the exemption going", async () => {
    const rig = await rigOf({
      cfg: { until: START + 4 * HOUR },
      sessions: [idle({ backgroundTasks: tasks })],
    });
    let n = 0;
    const tick = () => {
      rig.server.setSession("a", { backgroundTasks: [{ ...tasks[0], id: `dev-${n++}` }] });
      rig.at(rig.clock.now() + 30 * MIN, tick);
    };
    rig.at(START + MIN, tick);
    await rig.run();
    expect(rig.server.wakes()).toEqual([]);
  });

  it("4: a repeating fault is notified once and the deadline is still enforced", async () => {
    const rig = await rigOf({ cfg: { until: START + 2 * HOUR }, sessions: [idle()] });
    // The fault comes before any stop check, so only the catch can enforce the deadline.
    rig.home.takeMarkers = () => {
      throw new TypeError("always");
    };
    const sleeps = [];
    const sleep = rig.clock.sleep.bind(rig.clock);
    rig.clock.sleep = (ms, opts) => {
      sleeps.push(opts?.fixed === true);
      return sleep(ms);
    };
    const result = await rig.run();
    expect(result.code).toBe("deadline");
    expect(rig.clock.now()).toBeLessThan(START + 2 * HOUR + 2 * MIN);
    expect(rig.notes.filter((n) => n.includes("keeps failing"))).toHaveLength(1);
    expect(sleeps.length).toBeGreaterThan(3);
    expect(sleeps.every(Boolean)).toBe(true);
    expect(rig.home.readJson("STOP").code).toBe("deadline");
  });

  it("5: a sample without five_hour is noticed after 30 minutes; start-side check is in the CLI tests", async () => {
    const rig = await rigOf({
      cfg: { until: START + 2 * HOUR, stallMinutes: 600 },
      sessions: [idle()],
    });
    rig.at(START + 5 * MIN, () => {
      rig.usage = { seven_day: week(0.1) };
    });
    await rig.run();
    expect(rig.notes.filter((n) => n.includes("cannot read usage"))).toHaveLength(1);
    expect(rig.server.wakes()).toEqual([]);
  });

  it("6: without a deadline, six hours of every session given up end the run with its own code", async () => {
    const rig = await rigOf({ cfg: { until: null, weeklyCap: 0.9 }, sessions: [idle()] });
    const result = await rig.run();
    expect(result.code).toBe("all_given_up");
    expect(rig.home.readJson("STOP").code).toBe("all_given_up");
    expect(rig.notes.some((n) => n.includes("given up for 6 hours"))).toBe(true);
  });
});
