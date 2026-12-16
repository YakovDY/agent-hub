/**
 * The take-over phase of "Continue in hub" (FB-7 part 2): the matrix of the plan on a fake
 * route, fake PID liveness and a fake roster. Time is a fake clock advanced by `sleep`.
 */

import { createLogger } from "@agent-hub/core/internal/log";
import type { SessionRecord } from "@agent-hub/core/internal/store/sessions";
import { describe, expect, it } from "vitest";
import type { ControlRequest } from "../swttch/control.ts";
import type { PluginSendResult } from "../swttch/registry.ts";
import type { PluginRoute } from "./message-router.ts";
import { TakeOver, type TakeOverOutcome } from "./take-over.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
const PID = 4242;

type Reply = PluginSendResult | (() => PluginSendResult);

function setup(
  options: {
    state?: SessionRecord["state"];
    holder?: SessionRecord["holder"];
    live?: boolean;
    route?: PluginRoute | undefined;
    activity?: Reply;
    release?: Reply;
    /** Seconds after `release` when the process exits (Infinity: never). */
    exitAfterMs?: number;
    /** The registry keeps listing the entry this long after the process died. */
    entryStaysMs?: number;
    /** The roster keeps showing live after exit until `endDead` ends it (never otherwise). */
    rosterStuck?: boolean;
    rosterLiveUntilMs?: number;
  } = {},
) {
  const now = { t: 0 };
  const record = {
    sessionId: S1,
    live: options.live ?? true,
    holder: options.holder ?? "plugin",
    state: options.state ?? "idle",
    pid: PID,
  } as SessionRecord;
  const pinnedRoute: PluginRoute = {
    state: "ok",
    actions: ["interrupt", "send_message", "activity", "release"],
    version: "0.39.4",
    pinned: true,
  };
  const route = "route" in options ? options.route : pinnedRoute;
  const calls: ControlRequest[] = [];
  let releasedAt: number | null = null;
  const ends: Array<[string, number]> = [];
  const resolve = (reply: Reply | undefined, fallback: PluginSendResult) =>
    typeof reply === "function" ? reply() : (reply ?? fallback);
  const exitAfter = options.exitAfterMs ?? 100;
  const dead = () => releasedAt !== null && now.t - releasedAt >= exitAfter;
  const takeOver = new TakeOver({
    async send(_target, request) {
      calls.push(request);
      if (request.action === "activity") {
        return resolve(options.activity, { ok: true, activity: "idle" });
      }
      const result = resolve(options.release, { ok: true });
      if (result.ok) releasedAt = now.t;
      return result;
    },
    entryPid: () =>
      dead() && now.t - (releasedAt ?? 0) >= exitAfter + (options.entryStaysMs ?? 0) ? null : PID,
    isAlive: () => !dead(),
    rescan: async () => {
      if (
        dead() &&
        !options.rosterStuck &&
        now.t - (releasedAt ?? 0) >= (options.rosterLiveUntilMs ?? 0)
      ) {
        record.live = false;
        record.holder = "none";
      }
    },
    roster: {
      entry: () => ({ record }),
      pluginRoute: () => route,
    },
    endDead(sessionId, pid) {
      ends.push([sessionId, pid]);
      if (dead()) {
        record.live = false;
        record.holder = "none";
      }
    },
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: () => {} }),
    sleep: async (ms) => {
      now.t += ms;
    },
    now: () => now.t,
    exitConfirmMs: 15_000,
    exitPollMs: 250,
    deadPidFallbackMs: 3_000,
  });
  return {
    takeOver,
    calls,
    ends,
    record,
    now,
    actions: () => calls.map((c) => c.action),
  };
}

function rejection(outcome: TakeOverOutcome) {
  if (outcome.ok) throw new Error("expected a rejection");
  return outcome;
}

describe("take-over: success", () => {
  it("activity idle, release {interrupt:false}, the process exits, entry and roster clear", async () => {
    const h = setup();
    expect(await h.takeOver.run(S1)).toEqual({ ok: true });
    expect(h.calls).toEqual([{ action: "activity" }, { action: "release", interrupt: false }]);
    expect(h.record.live).toBe(false);
  });

  it("is a no-op for a session that is not plugin-held or not live", async () => {
    for (const options of [
      { holder: "none" as const },
      { holder: "host" as const },
      { live: false },
    ]) {
      const h = setup(options);
      expect(await h.takeOver.run(S1)).toEqual({ ok: true });
      expect(h.calls).toEqual([]);
    }
  });

  it("the dead-PID fallback ends a roster entry that stays live, after 3 s", async () => {
    const h = setup({ rosterLiveUntilMs: 1_000_000 });
    expect(await h.takeOver.run(S1)).toEqual({ ok: true });
    expect(h.ends).toEqual([[S1, PID]]);
    expect(h.now.t).toBeGreaterThanOrEqual(3_000);
    expect(h.now.t).toBeLessThan(4_000);
  });
});

describe("take-over: refusals before release", () => {
  it.each(["working", "waiting"] as const)("roster %s: turn_running, no call", async (state) => {
    const h = setup({ state });
    const r = rejection(await h.takeOver.run(S1));
    expect(r).toMatchObject({
      status: 409,
      code: "channel_busy",
      details: { reason: "turn_running" },
    });
    expect(h.calls).toEqual([]);
  });

  it.each(["running", "awaiting"])(
    "route activity %s: turn_running, no release",
    async (activity) => {
      const h = setup({ activity: { ok: true, activity } });
      const r = rejection(await h.takeOver.run(S1));
      expect(r).toMatchObject({
        status: 409,
        code: "channel_busy",
        details: { reason: "turn_running" },
      });
      expect(h.actions()).toEqual(["activity"]);
    },
  );

  it("an unreadable activity reply fails closed", async () => {
    const h = setup({ activity: { ok: true, activity: null } });
    const r = rejection(await h.takeOver.run(S1));
    expect(r).toMatchObject({ status: 502, code: "channel_failed", details: { stage: "release" } });
    expect(h.actions()).toEqual(["activity"]);
  });

  it.each([
    ["no route", undefined],
    ["route failing", { state: "failing", actions: [], pinned: true } as PluginRoute],
    [
      "release not listed",
      { state: "ok", actions: ["send_message", "activity"], pinned: true } as PluginRoute,
    ],
    [
      "unpinned (0.40.x)",
      {
        state: "ok",
        actions: ["send_message", "activity", "release"],
        version: "0.40.1",
        pinned: false,
      } as PluginRoute,
    ],
  ])("%s: unsupported release_not_offered, no call", async (_name, route) => {
    const h = setup({ route });
    const r = rejection(await h.takeOver.run(S1));
    expect(r).toMatchObject({
      status: 422,
      code: "unsupported",
      details: { reason: "release_not_offered" },
    });
    expect(h.calls).toEqual([]);
  });

  it("a failing route is release_not_offered for both calls", async () => {
    for (const options of [
      { activity: { ok: false, kind: "failing" } as PluginSendResult },
      { release: { ok: false, kind: "failing" } as PluginSendResult },
    ]) {
      const h = setup(options);
      expect(rejection(await h.takeOver.run(S1))).toMatchObject({
        status: 422,
        code: "unsupported",
        details: { reason: "release_not_offered" },
      });
    }
  });

  it.each([
    { ok: false, kind: "timeout" },
    { ok: false, kind: "refused" },
    { ok: false, kind: "not_holding", status: 404 },
    { ok: false, kind: "status", status: 500 },
  ] as PluginSendResult[])(
    "a failed activity call (%j) is channel_failed reason activity, no release",
    async (activity) => {
      const h = setup({ activity });
      expect(rejection(await h.takeOver.run(S1))).toMatchObject({
        status: 502,
        code: "channel_failed",
        details: { stage: "release", reason: "activity" },
      });
      expect(h.actions()).toEqual(["activity"]);
    },
  );

  it("the registry refusing the call (missing) is release_not_offered too", async () => {
    const h = setup({ activity: { ok: false, kind: "missing" } });
    expect(rejection(await h.takeOver.run(S1))).toMatchObject({
      code: "unsupported",
      details: { reason: "release_not_offered" },
    });
  });
});

describe("take-over: release failures leave the session with the plugin", () => {
  it("409 is channel_busy turn_running", async () => {
    const h = setup({ release: { ok: false, kind: "busy", status: 409 } });
    expect(rejection(await h.takeOver.run(S1))).toMatchObject({
      status: 409,
      code: "channel_busy",
      details: { reason: "turn_running" },
    });
    expect(h.record.live).toBe(true);
  });

  it("another status is channel_failed {stage: release, status}", async () => {
    const h = setup({ release: { ok: false, kind: "status", status: 500 } });
    expect(rejection(await h.takeOver.run(S1))).toMatchObject({
      status: 502,
      code: "channel_failed",
      details: { stage: "release", status: 500 },
    });
  });

  it.each(["timeout", "refused"] as const)(
    "%s is channel_failed {stage: release, reason}",
    async (kind) => {
      const h = setup({ release: { ok: false, kind } });
      expect(rejection(await h.takeOver.run(S1))).toMatchObject({
        status: 502,
        code: "channel_failed",
        details: { stage: "release", reason: kind },
      });
    },
  );
});

describe("take-over: exit confirmation", () => {
  it("a process that stays alive: channel_failed {stage: exit} after 15 s, nothing ended", async () => {
    const h = setup({ exitAfterMs: Number.POSITIVE_INFINITY });
    const r = rejection(await h.takeOver.run(S1));
    expect(r).toMatchObject({ status: 502, code: "channel_failed", details: { stage: "exit" } });
    expect(h.now.t).toBeGreaterThanOrEqual(15_000);
    expect(h.ends).toEqual([]);
    expect(h.record.live).toBe(true);
  });

  it("a registry entry that stays listed: channel_failed {stage: exit}", async () => {
    const h = setup({ entryStaysMs: 1_000_000 });
    expect(rejection(await h.takeOver.run(S1))).toMatchObject({
      code: "channel_failed",
      details: { stage: "exit" },
    });
    // The roster fallback is never used while the entry is listed.
    expect(h.ends).toEqual([]);
  });

  it("a slow exit within 15 s is still accepted", async () => {
    const h = setup({ exitAfterMs: 9_000 });
    expect(await h.takeOver.run(S1)).toEqual({ ok: true });
  });
});

describe("take-over: concurrency", () => {
  it("a second take-over of the same session is refused while one runs", async () => {
    const h = setup({ exitAfterMs: 5_000 });
    const first = h.takeOver.run(S1);
    expect(h.takeOver.inProgress(S1)).toBe(true);
    const second = rejection(await h.takeOver.run(S1));
    expect(second).toMatchObject({
      status: 409,
      code: "channel_busy",
      details: { reason: "take_over_in_progress" },
    });
    expect(await first).toEqual({ ok: true });
    expect(h.takeOver.inProgress(S1)).toBe(false);
    // Only the first one called the route.
    expect(h.actions()).toEqual(["activity", "release"]);
  });
});
