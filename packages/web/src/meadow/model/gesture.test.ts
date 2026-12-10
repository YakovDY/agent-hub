import { describe, expect, it } from "vitest";
import {
  CLICK_MS,
  DIZZY_MAX_MS,
  DIZZY_MIN_MS,
  dizzyMs,
  Gesture,
  type GestureEvent,
  SHAKE_TRAVEL,
} from "./gesture.ts";

const kinds = (events: GestureEvent[]): string[] => events.map((e) => e.kind);

/** A lifted gesture at (100, 100), t = 0, ready for samples. */
function lifted(): Gesture {
  const g = new Gesture();
  g.down(100, 100, 0);
  expect(kinds(g.move(110, 100, 10))).toEqual(["lift"]);
  return g;
}

/** Side to side: `strokes` strokes of `travel` px, one every `step` ms, from x = 110. */
function shake(g: Gesture, strokes: number, travel: number, step: number): number {
  let x = 110;
  let t = 10;
  for (let i = 0; i < strokes; i++) {
    x += i % 2 === 0 ? travel : -travel;
    t += step;
    g.move(x, 100, t);
  }
  return t;
}

describe("gesture: click, lift, cancel (AD-91)", () => {
  it("down and up within 250 ms and 4 px is one click at the press point", () => {
    const g = new Gesture();
    g.down(10, 10, 1000);
    expect(g.move(12, 11, 1050)).toEqual([]);
    expect(g.up(13, 12, 1000 + CLICK_MS)).toEqual([{ kind: "click", x: 10, y: 10 }]);
    expect(g.up(13, 12, 1100)).toEqual([]);
  });

  it("a press on empty ground lifts nothing", () => {
    const g = new Gesture();
    g.down(0, 0, 0, false);
    expect(g.move(50, 50, 10)).toEqual([]);
    expect(g.tick(1000)).toEqual([]);
    expect(g.up(50, 50, 1100)).toEqual([]);
  });

  it("holding 250 ms lifts exactly once; the release is a gentle landing with no nudge", () => {
    const g = new Gesture();
    g.down(5, 5, 0);
    expect(g.tick(249)).toEqual([]);
    expect(g.tick(250)).toEqual([{ kind: "lift", x: 5, y: 5, px: 5, py: 5 }]);
    expect(g.tick(400)).toEqual([]);
    expect(g.up(5, 5, 500)).toEqual([
      { kind: "release", slam: false, nudge: false, shakeAt: null },
    ]);
  });

  it("moving more than 4 px lifts exactly once, and a plain drop sends nothing", () => {
    const g = new Gesture();
    g.down(0, 0, 0);
    expect(g.move(4, 0, 10)).toEqual([]);
    expect(kinds(g.move(5, 0, 20))).toEqual(["lift"]);
    expect(g.move(80, 40, 400)).toEqual([]);
    expect(g.up(80, 40, 800)).toEqual([
      { kind: "release", slam: false, nudge: false, shakeAt: null },
    ]);
  });

  it("a press held past 250 ms and released without a tick is a lift and a landing", () => {
    const g = new Gesture();
    g.down(0, 0, 0);
    expect(kinds(g.up(0, 0, 300))).toEqual(["lift", "release"]);
  });

  it("cancel puts a lifted slime down without a nudge, even after a shake", () => {
    const g = lifted();
    shake(g, 6, 30, 100);
    expect(g.shaken).toBe(true);
    expect(g.cancel()).toEqual([{ kind: "cancel" }]);
    expect(g.up(0, 0, 2000)).toEqual([]);
    const h = new Gesture();
    h.down(0, 0, 0);
    expect(h.cancel()).toEqual([]);
  });
});

describe("gesture: shake (AD-91)", () => {
  it("three reversals are not a shake", () => {
    const g = lifted();
    // Four strokes of 30 px give three reversals.
    shake(g, 4, 30, 100);
    expect(g.shaken).toBe(false);
  });

  it("four reversals within 800 ms are a shake, shown until 300 ms after the last one", () => {
    const g = lifted();
    const last = shake(g, 5, 30, 150);
    expect(g.shaken).toBe(true);
    expect(g.shaking(last + 299)).toBe(true);
    expect(g.shaking(last + 300)).toBe(false);
  });

  it("the last shake reversal is reported while held and on the release (the dizzy timer, FB-37)", () => {
    const g = lifted();
    expect(g.lastShakeAt).toBeNull();
    const last = shake(g, 5, 30, 150);
    expect(g.lastShakeAt).toBe(last);
    const events = g.up(140, 100, last + 400);
    expect(events).toEqual([{ kind: "release", slam: false, nudge: true, shakeAt: last }]);
    expect(g.lastShakeAt).toBeNull();
  });

  it("four reversals spread over 900 ms are not a shake", () => {
    const g = lifted();
    shake(g, 5, 30, 300);
    expect(g.shaken).toBe(false);
  });

  it("strokes of 17 px do not count, 18 px do", () => {
    const short = lifted();
    shake(short, 8, SHAKE_TRAVEL - 1, 60);
    expect(short.shaken).toBe(false);
    const enough = lifted();
    shake(enough, 8, SHAKE_TRAVEL, 60);
    expect(enough.shaken).toBe(true);
  });

  it("a vertical shake is not a shake (side to side only)", () => {
    const g = lifted();
    let y = 100;
    let t = 10;
    for (let i = 0; i < 6; i++) {
      y += i % 2 === 0 ? 30 : -30;
      t += 100;
      g.move(110, y, t);
    }
    expect(g.shaken).toBe(false);
  });
});

describe("gesture: slam and the one nudge (AD-91)", () => {
  /** A drop with a downward pointer speed of `speed` CSS px/s over the last 80 ms. */
  function drop(speed: number): GestureEvent[] {
    const g = lifted();
    g.move(110, 100, 100);
    return g.up(110, 100 + (speed * 80) / 1000, 180);
  }

  it("900 px/s down is a slam and one nudge; 850 px/s is a gentle landing", () => {
    expect(drop(900)).toEqual([{ kind: "release", slam: true, nudge: true, shakeAt: null }]);
    expect(drop(850)).toEqual([{ kind: "release", slam: false, nudge: false, shakeAt: null }]);
  });

  it("a fast upward release is not a slam", () => {
    expect(drop(-1500)).toEqual([{ kind: "release", slam: false, nudge: false, shakeAt: null }]);
  });

  it("a shake followed by a slam gives one nudge; a shake and a gentle drop gives one too", () => {
    const g = lifted();
    const t = shake(g, 6, 30, 100);
    g.move(110, 100, t + 100);
    expect(g.up(110, 172, t + 180)).toEqual([
      expect.objectContaining({ kind: "release", slam: true, nudge: true }),
    ]);
    const h = lifted();
    const u = shake(h, 6, 30, 100);
    expect(h.up(140, 100, u + 400)).toEqual([
      expect.objectContaining({ kind: "release", slam: false, nudge: true }),
    ]);
  });

  it("a new press starts a clean gesture", () => {
    const g = lifted();
    shake(g, 6, 30, 100);
    g.up(0, 0, 2000);
    g.down(0, 0, 3000);
    g.tick(3300);
    expect(g.shaken).toBe(false);
    expect(g.up(0, 0, 3400)).toEqual([
      { kind: "release", slam: false, nudge: false, shakeAt: null },
    ]);
  });
});

describe("gesture: dizzy time after a shake (FB-37)", () => {
  it("is 2 to 5 s, seeded by the slime and its gesture, and varies", () => {
    const seen = new Set<number>();
    for (let n = 0; n < 200; n++) {
      const ms = dizzyMs("s:s1", n);
      expect(ms).toBeGreaterThanOrEqual(DIZZY_MIN_MS);
      expect(ms).toBeLessThan(DIZZY_MAX_MS);
      expect(dizzyMs("s:s1", n)).toBe(ms);
      seen.add(Math.round(ms));
    }
    expect(DIZZY_MIN_MS).toBe(2000);
    expect(DIZZY_MAX_MS).toBe(5000);
    expect(seen.size).toBeGreaterThan(150);
    expect(dizzyMs("s:s1", 0)).not.toBe(dizzyMs("s:s2", 0));
  });
});
