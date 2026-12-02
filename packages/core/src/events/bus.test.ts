import { describe, expect, it } from "vitest";
import { EventBus, type FreshnessSampleEvent, RING_MAX_AGE_MS, RING_MAX_EVENTS } from "./bus.ts";

const EPOCH = "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";

function bus(options: { maxEvents?: number } = {}) {
  const clock = { now: Date.parse("2026-12-01T10:00:00.000Z") };
  return { bus: new EventBus({ epoch: EPOCH, now: () => clock.now, ...options }), clock };
}

function publishN(target: EventBus, n: number): void {
  for (let i = 0; i < n; i += 1) target.publish("test.event", { i });
}

describe("event bus ring buffer", () => {
  it("replays the events after a buffered seq, in order", () => {
    const { bus: b } = bus();
    publishN(b, 5);
    const result = b.resume(EPOCH, 3);
    expect(result).toEqual({ events: [expect.any(Object), expect.any(Object)] });
    if (!("events" in result)) throw new Error("expected events");
    expect(result.events.map((e) => e.seq)).toEqual([4, 5]);
    expect(result.events.map((e) => e.data)).toEqual([{ i: 3 }, { i: 4 }]);
  });

  it("replays nothing at the current seq, also before any event", () => {
    const { bus: b } = bus();
    expect(b.resume(EPOCH, 0)).toEqual({ events: [] });
    publishN(b, 2);
    expect(b.resume(EPOCH, 2)).toEqual({ events: [] });
    expect("events" in b.resume(EPOCH, 0) && b.resume(EPOCH, 0)).toMatchObject({
      events: [{ seq: 1 }, { seq: 2 }],
    });
  });

  it("keeps the last 2,000 events: oldest − 1 replays, older is a gap", () => {
    const { bus: b } = bus();
    publishN(b, RING_MAX_EVENTS + 1);
    // Buffer holds seq 2..2001: resuming from 1 replays all 2,000, from 0 is a gap.
    const fromOne = b.resume(EPOCH, 1);
    expect("events" in fromOne && fromOne.events.length).toBe(RING_MAX_EVENTS);
    expect(b.resume(EPOCH, 0)).toEqual({ resync: "gap" });
  });

  it("drops events older than 15 minutes, on lookup too", () => {
    const { bus: b, clock } = bus();
    publishN(b, 2);
    clock.now += RING_MAX_AGE_MS;
    expect("events" in b.resume(EPOCH, 0)).toBe(true);
    clock.now += 1;
    expect(b.resume(EPOCH, 0)).toEqual({ resync: "gap" });
    // Everything aged out: only the current seq is still a valid position.
    expect(b.resume(EPOCH, 2)).toEqual({ events: [] });
    expect(b.resume(EPOCH, 1)).toEqual({ resync: "gap" });
    b.publish("test.event", {});
    expect(b.resume(EPOCH, 2)).toMatchObject({ events: [{ seq: 3 }] });
  });

  it("drops by age on publish", () => {
    const { bus: b, clock } = bus();
    publishN(b, 3);
    clock.now += RING_MAX_AGE_MS + 1;
    publishN(b, 1);
    expect(b.resume(EPOCH, 3)).toMatchObject({ events: [{ seq: 4 }] });
    expect(b.resume(EPOCH, 2)).toEqual({ resync: "gap" });
  });

  it("answers a future seq or a negative one with gap", () => {
    const { bus: b } = bus();
    publishN(b, 2);
    expect(b.resume(EPOCH, 3)).toEqual({ resync: "gap" });
    expect(b.resume(EPOCH, -1)).toEqual({ resync: "gap" });
  });

  it("answers another epoch with epoch_changed", () => {
    const { bus: b } = bus();
    publishN(b, 1);
    expect(b.resume("ep_01J00000000000000000000000", 1)).toEqual({ resync: "epoch_changed" });
  });

  it("honours a smaller count bound", () => {
    const { bus: b } = bus({ maxEvents: 3 });
    publishN(b, 5);
    expect(b.resume(EPOCH, 2)).toMatchObject({ events: [{ seq: 3 }, { seq: 4 }, { seq: 5 }] });
    expect(b.resume(EPOCH, 1)).toEqual({ resync: "gap" });
  });
});

describe("event bus hold (reconcile)", () => {
  it("numbers and buffers held events without delivering them, then sends one notice", () => {
    const { bus: b } = bus();
    const live: number[] = [];
    const notices: string[] = [];
    b.subscribe((event) => live.push(event.seq));
    b.onControl((reason) => notices.push(reason));
    publishN(b, 1);
    expect(b.held).toBe(false);
    b.hold();
    expect(b.held).toBe(true);
    publishN(b, 2);
    expect(live).toEqual([1]);
    expect(b.seq).toBe(3);
    // Held events are replayable.
    expect(b.resume(EPOCH, 1)).toMatchObject({ events: [{ seq: 2 }, { seq: 3 }] });
    b.release("reconcile");
    expect(b.held).toBe(false);
    expect(notices).toEqual(["reconcile"]);
    // Held events are never delivered live afterwards; new ones are.
    publishN(b, 1);
    expect(live).toEqual([1, 4]);
  });

  it("release without a hold sends nothing; an unsubscribed listener gets nothing", () => {
    const { bus: b } = bus();
    const notices: string[] = [];
    const off = b.onControl((reason) => notices.push(reason));
    b.release("reconcile");
    expect(notices).toEqual([]);
    b.hold();
    b.release("reconcile");
    off();
    b.hold();
    b.release("reconcile");
    expect(notices).toEqual(["reconcile"]);
  });

  it("a throwing control listener does not keep the notice from the others", () => {
    const { bus: b } = bus();
    const notices: string[] = [];
    b.onControl(() => {
      throw new Error("socket mid-close");
    });
    b.onControl((reason) => notices.push(reason));
    b.hold();
    b.release("reconcile");
    expect(notices).toEqual(["reconcile"]);
  });
});

describe("event bus freshness samples", () => {
  function sampling() {
    const clock = { now: Date.parse("2026-12-01T10:00:00.000Z") };
    const samples: FreshnessSampleEvent[] = [];
    const b = new EventBus({
      epoch: EPOCH,
      now: () => clock.now,
      onSample: (sample) => samples.push(sample),
    });
    return { b, clock, samples };
  }
  const origin = (source: string, sourceAt: number) => ({ source, sourceAt });

  it("samples a sourced event once, after its first write to a listener", () => {
    const { b, clock, samples } = sampling();
    const order: string[] = [];
    b.subscribe(() => order.push("socket"));
    b.withOrigin(origin("hook:Stop", clock.now - 40), () => {
      b.publish("session.updated", {});
      order.push(`samples:${samples.length}`);
      b.publish("health.updated", {});
    });
    expect(order).toEqual(["socket", "samples:1", "socket"]);
    expect(samples).toEqual([
      {
        eventType: "session.updated",
        source: "hook:Stop",
        leftAt: clock.now,
        sourceAt: clock.now - 40,
      },
      {
        eventType: "health.updated",
        source: "hook:Stop",
        leftAt: clock.now,
        sourceAt: clock.now - 40,
      },
    ]);
    // Replays are never sampled.
    expect("events" in b.resume(EPOCH, 0)).toBe(true);
    expect(samples).toHaveLength(2);
  });

  it("does not sample without a listener, outside withOrigin, or with a null origin", () => {
    const { b, clock, samples } = sampling();
    b.withOrigin(origin("poll", clock.now), () => b.publish("session.updated", {}));
    const off = b.subscribe(() => {});
    b.publish("device.paired", {});
    b.withOrigin(null, () => b.publish("session.updated", {}));
    off();
    b.withOrigin(origin("poll", clock.now), () => b.publish("session.updated", {}));
    expect(samples).toEqual([]);
  });

  it("restores the previous origin after a nested or throwing withOrigin", () => {
    const { b, clock, samples } = sampling();
    b.subscribe(() => {});
    b.withOrigin(origin("command", clock.now), () => {
      b.withOrigin(origin("hook:Stop", clock.now), () => b.publish("a", {}));
      b.publish("b", {});
    });
    expect(() =>
      b.withOrigin(origin("poll", clock.now), () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    b.publish("c", {});
    expect(samples.map((s) => `${s.eventType}:${s.source}`)).toEqual(["a:hook:Stop", "b:command"]);
  });

  it("samples held events at release, with leftAt = release time, only for a control listener", () => {
    const { b, clock, samples } = sampling();
    b.subscribe(() => {});
    b.hold();
    b.withOrigin(origin("reconcile", clock.now), () => b.publish("session.updated", {}));
    b.publish("health.updated", {});
    clock.now += 900;
    expect(samples).toEqual([]);
    // No control listener: the held changes left for nobody.
    b.release("reconcile");
    expect(samples).toEqual([]);

    b.onControl(() => {});
    b.hold();
    b.withOrigin(origin("reconcile", clock.now), () => b.publish("session.updated", {}));
    clock.now += 1200;
    b.release("reconcile");
    expect(samples).toEqual([
      {
        eventType: "session.updated",
        source: "reconcile",
        leftAt: clock.now,
        sourceAt: clock.now - 1200,
      },
    ]);
    b.release("reconcile");
    expect(samples).toHaveLength(1);
  });

  it("a throwing onSample never keeps an event from its listeners", () => {
    const seen: number[] = [];
    const b = new EventBus({
      epoch: EPOCH,
      onSample: () => {
        throw new Error("store gone");
      },
    });
    b.subscribe((event) => seen.push(event.seq));
    b.withOrigin(origin("poll", 0), () => {
      b.publish("a", {});
      b.publish("b", {});
    });
    expect(seen).toEqual([1, 2]);
  });
});
