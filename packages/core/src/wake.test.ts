/**
 * Wake detection with an injected clock (story 1.7, criteria 5, 9): a wall clock more than
 * `jumpMs` ahead of the monotonic clock between two ticks is a wake; less, or backwards, is
 * not; `injectJump` (the dev clock-jump route) drives the same path on the next tick.
 */
import { describe, expect, it } from "vitest";
import type { Timers } from "./domain/clock.ts";
import { createLogger } from "./log.ts";
import { WakeDetector } from "./wake.ts";

class ManualTimers implements Timers {
  wall = Date.parse("2026-12-01T10:00:00.000Z");
  mono = 5000;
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

  get count(): number {
    return this.pending.size;
  }

  /** Advances both clocks by `ms` (wall by `wallMs`) and runs the timers due by then. */
  advance(ms: number, wallMs = ms): void {
    const end = this.mono + ms;
    this.wall += wallMs - ms;
    for (;;) {
      const due = [...this.pending.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.pending.delete(due[0]);
      this.wall += due[1].at - this.mono;
      this.mono = due[1].at;
      due[1].fn();
    }
    this.wall += end - this.mono;
    this.mono = end;
  }
}

function setup(strategy?: "monotonic" | "drift") {
  const timers = new ManualTimers();
  const lines: string[] = [];
  let wakes = 0;
  const detector = new WakeDetector({
    jumpMs: 30_000,
    tickMs: 1000,
    onWake: () => {
      wakes += 1;
    },
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => lines.push(l) }),
    clock: timers.clock,
    timers,
    ...(strategy ? { strategy } : {}),
  });
  return {
    timers,
    detector,
    wakes: () => wakes,
    logs: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe("WakeDetector", () => {
  it("drift strategy: both clocks advancing 41 s in one tick is a wake; monotonic sees none", () => {
    const d = setup("drift");
    d.detector.start();
    d.timers.wall += 41_000;
    d.timers.mono += 41_000;
    d.detector.tick();
    expect(d.wakes()).toBe(1);
    d.detector.stop();
    const m = setup("monotonic");
    m.detector.start();
    m.timers.wall += 41_000;
    m.timers.mono += 41_000;
    m.detector.tick();
    expect(m.wakes()).toBe(0);
    m.detector.stop();
  });

  it("sees no wake while both clocks move together", () => {
    const t = setup();
    t.detector.start();
    t.timers.advance(10_000);
    expect(t.wakes()).toBe(0);
    expect(t.logs()).toEqual([]);
    t.detector.stop();
  });

  it("a wall jump of +60 s on one tick is a wake on that tick", () => {
    const t = setup();
    t.detector.start();
    t.timers.advance(3000);
    // The Mac slept: the monotonic clock paused, the wall clock moved 60 s.
    t.timers.wall += 60_000;
    expect(t.wakes()).toBe(0);
    t.timers.advance(1000);
    expect(t.wakes()).toBe(1);
    expect(t.logs()).toEqual([expect.objectContaining({ event: "wake_detected", jumpMs: 60_000 })]);
    t.timers.advance(5000);
    expect(t.wakes()).toBe(1);
    t.detector.stop();
  });

  it("a wall jump of +20 s (below 30 s) is not a wake", () => {
    const t = setup();
    t.detector.start();
    t.timers.advance(1000);
    t.timers.wall += 20_000;
    t.timers.advance(3000);
    expect(t.wakes()).toBe(0);
    t.detector.stop();
  });

  it("a wall clock set backwards is not a wake", () => {
    const t = setup();
    t.detector.start();
    t.timers.advance(1000);
    t.timers.wall -= 3_600_000;
    t.timers.advance(3000);
    expect(t.wakes()).toBe(0);
    t.detector.stop();
  });

  it("injectJump(60000) is a wake on the next tick, once", () => {
    const t = setup();
    t.detector.start();
    t.timers.advance(500);
    t.detector.injectJump(60_000);
    expect(t.wakes()).toBe(0);
    t.timers.advance(500);
    expect(t.wakes()).toBe(1);
    expect(t.logs()).toEqual([expect.objectContaining({ event: "wake_detected", jumpMs: 60_000 })]);
    t.timers.advance(10_000);
    expect(t.wakes()).toBe(1);
    t.detector.stop();
  });

  it("tick() compares with the previous tick only; stop() cancels the timer", () => {
    const t = setup();
    t.detector.start();
    expect(t.timers.count).toBe(1);
    t.timers.wall += 31_000;
    expect(t.detector.tick()).toBe(true);
    expect(t.detector.tick()).toBe(false);
    t.detector.stop();
    expect(t.timers.count).toBe(0);
    t.timers.wall += 60_000;
    t.timers.advance(5000);
    expect(t.wakes()).toBe(1);
  });

  it("a throwing onWake is logged by name and the ticks go on", () => {
    const timers = new ManualTimers();
    const lines: string[] = [];
    const detector = new WakeDetector({
      jumpMs: 30_000,
      tickMs: 1000,
      onWake: () => {
        throw new RangeError("boom /secret");
      },
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => lines.push(l) }),
      clock: timers.clock,
      timers,
    });
    detector.start();
    detector.injectJump(40_000);
    timers.advance(1000);
    expect(timers.count).toBe(1);
    expect(lines.map((l) => JSON.parse(l).event)).toEqual(["wake_detected", "wake_handler_failed"]);
    expect(lines.join("")).not.toContain("secret");
    detector.stop();
  });
});
