/**
 * The reconcile (story 1.7, criteria 4, 5, 9) with Claude's steps plugged into the core's
 * generic `Reconciler` (FB-49 P4: the steps are `ClaudeReconcileSteps`) on a fake
 * clock: step order, the single retry 300 ms after a failed poll, the 5 s budget with 2 s poll timeouts, the registry step cut,
 * held events and one resync at the end, single flight with one queued run.
 */

import type { Timers } from "@agent-hub/core/internal/domain/clock";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { EventBus } from "@agent-hub/core/internal/events/bus";
import { createLogger } from "@agent-hub/core/internal/log";
import { Reconciler, type ReconcilerOptions } from "@agent-hub/core/internal/reconcile";
import { describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import { AgentsPoller, type RunResult } from "./agents-poller/poller.ts";
import { ClaudeReconcileSteps, type ReconcileStepsOptions } from "./reconcile-steps.ts";
import type { PollFailedSignal, PollSignal } from "./signals.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const S1 = "11111111-1111-4111-8111-111111111111";

/** Lets every pending promise chain settle (one macrotask turn drains the microtasks). */
function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** A fake clock whose `sleep` timers run only when `drive` advances time to them. */
class FakeTime implements Timers {
  mono = 1000;
  wall = T0;
  private seq = 0;
  private readonly pending = new Map<number, { at: number; fn: () => void }>();
  readonly clock = { wall: () => this.wall, mono: () => this.mono };

  set(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.pending.set(id, { at: this.mono + ms, fn });
    return id;
  }

  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }

  readonly sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      this.set(resolve, ms);
    });

  /** Advances to each next timer until `promise` settles; throws when nothing is pending. */
  async drive<T>(promise: Promise<T>): Promise<T> {
    let settled = false;
    promise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    for (;;) {
      await flush();
      if (settled) return promise;
      const next = [...this.pending.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) throw new Error("stuck: nothing pending");
      this.pending.delete(next[0]);
      this.wall += next[1].at - this.mono;
      this.mono = next[1].at;
      next[1].fn();
    }
  }
}

function capture() {
  const lines: string[] = [];
  const log = createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => lines.push(l) });
  const events = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return { log, events };
}

function pollOk(time: FakeTime): PollSignal {
  const at = { wall: time.wall, mono: time.mono };
  return { kind: "poll", rows: [], startedAt: at, endedAt: at };
}

function pollFailed(time: FakeTime): PollFailedSignal {
  const at = { wall: time.wall, mono: time.mono };
  return { kind: "pollFailed", startedAt: at, endedAt: at, reason: "timeout" };
}

type Overrides = Partial<ReconcilerOptions> & Partial<ReconcileStepsOptions>;

function reconciler(time: FakeTime, overrides: Overrides = {}) {
  const { log, events } = capture();
  const steps: string[] = [];
  const bus = new EventBus({ epoch: "ep_TEST", now: () => time.wall });
  const {
    pollNow,
    rescanRegistry,
    probeTick,
    reconcileHosts,
    hasProjects,
    sleep,
    pollTimeoutMs,
    retryDelayMs,
    ...rest
  } = overrides;
  const claude = new ClaudeReconcileSteps({
    pollNow:
      pollNow ??
      (async (timeoutMs) => {
        steps.push(`poll:${timeoutMs}@${time.mono}`);
        await time.sleep(100);
        return pollOk(time);
      }),
    rescanRegistry:
      rescanRegistry ??
      (async () => {
        steps.push(`rescan@${time.mono}`);
      }),
    probeTick: probeTick ?? (() => steps.push(`probe@${time.mono}`)),
    ...(reconcileHosts ? { reconcileHosts } : {}),
    hasProjects: hasProjects ?? (() => true),
    clock: time.clock,
    sleep: sleep ?? time.sleep,
    log,
    pollTimeoutMs: pollTimeoutMs ?? 2000,
    ...(retryDelayMs === undefined ? {} : { retryDelayMs }),
  });
  const options: ReconcilerOptions = {
    bus,
    reconcilePlugins: (trigger, budgetMs) => claude.run(trigger, budgetMs),
    closeWaits: (trigger) => steps.push(`waits:${trigger}`),
    clock: time.clock,
    log,
    ...rest,
  };
  return { reconciler: new Reconciler(options), bus, steps, events, log };
}

describe("Reconciler", () => {
  it("runs hold → rescan → poll → probe → waits → reconciledAt → release, logging content-free", async () => {
    const time = new FakeTime();
    const { reconciler: r, bus, steps, events } = reconciler(time);
    const order: string[] = [];
    const hold = bus.hold.bind(bus);
    bus.hold = () => {
      order.push("hold");
      hold();
    };
    bus.onControl((reason) => order.push(`release:${reason}:${r.reconciledAt}`));
    expect(r.reconciledAt).toBeNull();

    const result = await time.drive(r.run("start"));
    expect(steps).toEqual(["rescan@1000", "poll:2000@1000", "probe@1100", "waits:start"]);
    expect(order).toEqual(["hold", `release:reconcile:${T0 + 100}`]);
    expect(r.reconciledAt).toBe(T0 + 100);
    expect(result).toEqual({ trigger: "start", poll: "ok", ms: 100 });
    expect(events()).toEqual([
      expect.objectContaining({ event: "reconcile_started", trigger: "start" }),
      expect.objectContaining({
        event: "reconcile_finished",
        trigger: "start",
        ms: 100,
        poll: "ok",
      }),
    ]);
  });

  it("calls onBegin after the hold and onFinish before the release, with the run's stamps", async () => {
    const time = new FakeTime();
    const order: string[] = [];
    const stamps: Record<string, unknown> = {};
    const { reconciler: r, bus } = reconciler(time, {
      closeWaits: (trigger, at) => {
        order.push(`waits:${trigger}`);
        stamps.waits = at;
      },
      onBegin: (trigger, at) => {
        order.push(`begin:${trigger}:held=${bus.held}`);
        stamps.begin = at;
      },
      onFinish: (trigger, startedAt, endedAt) => {
        order.push(`finish:${trigger}:held=${bus.held}`);
        stamps.finish = [startedAt, endedAt];
      },
    });
    bus.onControl(() => order.push("release"));
    await time.drive(r.run("wake"));
    expect(order).toEqual([
      "begin:wake:held=true",
      "waits:wake",
      "finish:wake:held=true",
      "release",
    ]);
    expect(stamps).toEqual({
      begin: { wall: T0, mono: 1000 },
      waits: { wall: T0 + 100, mono: 1100 },
      finish: [
        { wall: T0, mono: 1000 },
        { wall: T0 + 100, mono: 1100 },
      ],
    });
  });

  it("a throwing onBegin or onFinish is logged by name and the bus is still released", async () => {
    const time = new FakeTime();
    const boom = () => {
      throw new TypeError("boom /secret");
    };
    const { reconciler: r, bus, events } = reconciler(time, { onBegin: boom, onFinish: boom });
    const notices: string[] = [];
    bus.onControl((reason) => notices.push(reason));
    expect(await time.drive(r.run("start"))).toMatchObject({ poll: "ok" });
    expect(notices).toEqual(["reconcile"]);
    expect(events().filter((e) => e.event === "reconcile_step_failed")).toEqual([
      expect.objectContaining({ step: "begin", name: "TypeError" }),
      expect.objectContaining({ step: "finish", name: "TypeError" }),
    ]);
    expect(JSON.stringify(events())).not.toContain("secret");
  });

  it("retries a failed poll exactly once, 300 ms later", async () => {
    const time = new FakeTime();
    const results = [pollFailed, pollOk];
    const calls: number[] = [];
    const { reconciler: r } = reconciler(time, {
      pollNow: async () => {
        calls.push(time.mono);
        await time.sleep(50);
        return (results.shift() ?? pollOk)(time);
      },
    });
    const result = await time.drive(r.run("wake"));
    expect(calls).toEqual([1000, 1350]);
    expect(result).toMatchObject({ trigger: "wake", poll: "ok", ms: 400 });
  });

  it("two failed polls (2 s timeouts): agentsPoll failing, stored states kept, done within 5 s", async () => {
    const time = new FakeTime();
    const roster = claudeRoster({
      roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
      isAlive: () => true,
      hookGraceMs: 1000,
      rosterWindowMs: 48 * 3_600_000,
      membership: new Membership({ realpath: (path) => path }),
    });
    for (const event of ["SessionStart", "UserPromptSubmit"] as const) {
      roster.apply({
        kind: "hook",
        event,
        meta: { hook_event_name: event, session_id: S1, cwd: "/w/a", prompt_id: "p1" },
        fields: [],
        pid: 4242,
        at: { wall: T0 - 60_000, mono: 0 },
      });
    }
    const before = { ...roster.entry(S1)?.record };
    expect(before).toMatchObject({ live: true, state: "working" });
    const timeouts: number[] = [];
    // A real poller whose child always times out (the run resolves at its timeout).
    const poller = new AgentsPoller({
      run: (timeoutMs): { result: Promise<RunResult>; kill(): void } => {
        timeouts.push(timeoutMs);
        return {
          result: time.sleep(timeoutMs).then(() => ({ ok: false, reason: "timeout" })),
          kill() {},
        };
      },
      hasProjects: () => true,
      anyBusy: () => roster.anyBusy(),
      busyMs: 4000,
      idleMs: 15000,
      onSignal: (signal) => roster.apply(signal),
      log: createLogger({ dir: null, stderr: () => {} }),
      clock: time.clock,
      timers: time,
    });
    const { reconciler: r, events } = reconciler(time, {
      pollNow: (timeoutMs) => poller.pollNow(timeoutMs),
    });
    const result = await time.drive(r.run("start"));
    expect(timeouts).toEqual([2000, 2000]);
    expect(result).toEqual({ trigger: "start", poll: "failed", ms: 4300 });
    expect(time.mono - 1000).toBeLessThanOrEqual(5000);
    expect(roster.health.agentsPoll).toBe("failing");
    expect(roster.entry(S1)?.record).toEqual(before);
    expect(events().at(-1)).toMatchObject({ event: "reconcile_finished", poll: "failed" });
  });

  it("cuts a registry step slower than its cap and still polls within the budget", async () => {
    const time = new FakeTime();
    const polls: number[] = [];
    const { reconciler: r, events } = reconciler(time, {
      rescanRegistry: () => time.sleep(60_000),
      pollNow: async (timeoutMs) => {
        polls.push(time.mono);
        await time.sleep(timeoutMs);
        return pollFailed(time);
      },
    });
    const result = await time.drive(r.run("start"));
    expect(polls).toEqual([1500, 3800]);
    expect(result?.ms).toBe(4800);
    expect(result?.ms).toBeLessThanOrEqual(5000);
    expect(events()).toContainEqual(
      expect.objectContaining({ event: "reconcile_step_timeout", step: "registry" }),
    );
  });

  it("caps the poll timeouts by the remaining budget", async () => {
    const time = new FakeTime();
    const timeouts: number[] = [];
    const { reconciler: r } = reconciler(time, {
      budgetMs: 3000,
      rescanRegistry: () => time.sleep(60_000),
      pollNow: async (timeoutMs) => {
        timeouts.push(timeoutMs);
        await time.sleep(timeoutMs);
        return pollFailed(time);
      },
    });
    const result = await time.drive(r.run("start"));
    expect(timeouts).toEqual([2000, 200]);
    expect(result?.ms).toBe(3000);
  });

  it("holds events (numbered, replayable, not delivered live) and ends with one resync notice", async () => {
    const time = new FakeTime();
    let bus: EventBus | null = null;
    const { reconciler: r, bus: b } = reconciler(time, {
      pollNow: async () => {
        bus?.publish("session.updated", { n: 1 });
        await time.sleep(100);
        bus?.publish("session.updated", { n: 2 });
        return pollOk(time);
      },
    });
    bus = b;
    b.publish("project.updated", { n: 0 });
    const live: number[] = [];
    const notices: string[] = [];
    b.subscribe((event) => live.push(event.seq));
    b.onControl((reason) => notices.push(reason));
    const running = r.run("wake");
    await flush();
    expect(b.held).toBe(true);
    await time.drive(running);
    expect(b.held).toBe(false);
    expect(live).toEqual([]);
    expect(b.seq).toBe(3);
    expect(b.resume("ep_TEST", 1)).toMatchObject({ events: [{ seq: 2 }, { seq: 3 }] });
    expect(notices).toEqual(["reconcile"]);
  });

  it("a wake during a run queues exactly one more run after it", async () => {
    const time = new FakeTime();
    const { reconciler: r, events } = reconciler(time);
    const first = r.run("start");
    await flush();
    expect(r.busy).toBe(true);
    const second = r.run("wake");
    const third = r.run("wake");
    expect(third).toBe(second);
    await time.drive(Promise.all([first, second]));
    expect(await first).toMatchObject({ trigger: "start" });
    expect(await second).toMatchObject({ trigger: "wake" });
    const started = events().filter((e) => e.event === "reconcile_started");
    expect(started.map((e) => e.trigger)).toEqual(["start", "wake"]);
    expect(r.busy).toBe(false);
  });

  it("with no project: skips rescan and poll, still probes, sets reconciledAt and releases", async () => {
    const time = new FakeTime();
    const { reconciler: r, steps, bus } = reconciler(time, { hasProjects: () => false });
    const notices: string[] = [];
    bus.onControl((reason) => notices.push(reason));
    const result = await time.drive(r.run("start"));
    expect(steps).toEqual(["probe@1000", "waits:start"]);
    expect(result).toEqual({ trigger: "start", poll: "skipped", ms: 0 });
    expect(r.reconciledAt).toBe(T0);
    expect(notices).toEqual(["reconcile"]);
  });

  it("runs the hosts step after probe and before waits with the remaining budget (E02 story 3)", async () => {
    const time = new FakeTime();
    const { reconciler: r, steps } = reconciler(time, {
      reconcileHosts: async (trigger, remainingMs) => {
        steps.push(`hosts:${trigger}:${remainingMs}@${time.mono}`);
        await time.sleep(50);
      },
    });
    const result = await time.drive(r.run("wake"));
    expect(steps).toEqual([
      "rescan@1000",
      "poll:2000@1000",
      "probe@1100",
      "hosts:wake:4900@1100",
      "waits:wake",
    ]);
    expect(result).toMatchObject({ ms: 150 });
  });

  it("runs the attention step after hosts and subagents and before waits, with the poll outcome (E03 story 4)", async () => {
    const time = new FakeTime();
    const { reconciler: r, steps } = reconciler(time, {
      reconcileHosts: async () => {
        steps.push("hosts");
      },
      reconcileSubagents: () => steps.push("subagents"),
      reconcileAttention: (trigger, poll) => steps.push(`attention:${trigger}:${poll}`),
    });
    await time.drive(r.run("start"));
    expect(steps.slice(-4)).toEqual(["hosts", "subagents", "attention:start:ok", "waits:start"]);
  });

  it("the attention step sees poll failed after two failed polls, and a throw does not stop the run", async () => {
    const time = new FakeTime();
    const {
      reconciler: r,
      steps,
      events,
    } = reconciler(time, {
      pollNow: async () => pollFailed(time),
      reconcileAttention: (trigger, poll) => {
        steps.push(`attention:${trigger}:${poll}`);
        throw new Error("boom");
      },
    });
    await time.drive(r.run("wake"));
    expect(steps).toEqual(["rescan@1000", "probe@1300", "attention:wake:failed", "waits:wake"]);
    expect(events()).toContainEqual(
      expect.objectContaining({ event: "reconcile_step_failed", step: "attention" }),
    );
  });

  it("runs the hosts step with no project registered", async () => {
    const time = new FakeTime();
    const { reconciler: r, steps } = reconciler(time, {
      hasProjects: () => false,
      reconcileHosts: async (trigger, remainingMs) => {
        steps.push(`hosts:${trigger}:${remainingMs}`);
      },
    });
    await time.drive(r.run("start"));
    expect(steps).toEqual(["probe@1000", "hosts:start:5000", "waits:start"]);
  });

  it("a failing hosts step is logged by name and the run goes on", async () => {
    const time = new FakeTime();
    const {
      reconciler: r,
      steps,
      events,
    } = reconciler(time, {
      reconcileHosts: async () => {
        throw new TypeError("boom /secret");
      },
    });
    await time.drive(r.run("start"));
    expect(steps.at(-1)).toBe("waits:start");
    expect(events()).toContainEqual(
      expect.objectContaining({ event: "reconcile_step_failed", step: "hosts", name: "TypeError" }),
    );
  });

  it("a throwing step is logged by name only; the run goes on and releases the bus", async () => {
    const time = new FakeTime();
    const {
      reconciler: r,
      steps,
      bus,
      events,
    } = reconciler(time, {
      probeTick: () => {
        throw new TypeError("boom /secret/path");
      },
      rescanRegistry: async () => {
        throw new Error("scan /secret");
      },
    });
    const result = await time.drive(r.run("start"));
    expect(result?.poll).toBe("ok");
    expect(steps).toEqual(["poll:2000@1000", "waits:start"]);
    expect(bus.held).toBe(false);
    const failed = events().filter((e) => e.event === "reconcile_step_failed");
    expect(failed).toEqual([
      expect.objectContaining({ step: "registry", name: "Error" }),
      expect.objectContaining({ step: "probe", name: "TypeError" }),
    ]);
    expect(JSON.stringify(events())).not.toContain("secret");
  });

  it("stop(): no queued run starts", async () => {
    const time = new FakeTime();
    const { reconciler: r, events } = reconciler(time);
    const first = r.run("start");
    const queued = r.run("wake");
    r.stop();
    await time.drive(first);
    expect(await queued).toBeNull();
    expect(await r.run("wake")).toBeNull();
    expect(events().filter((e) => e.event === "reconcile_started")).toHaveLength(1);
  });
});
