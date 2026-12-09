import { describe, expect, it } from "vitest";
import { CARRY_EASE, Carry, FALL_G, type Pt } from "./carry.ts";

const free = (p: Pt): Pt => p;
const SNAP = 1;

describe("carry: the shadow follows the FB-14 rule", () => {
  it("over a trace up, sideways, down below the start and back up", () => {
    const carry = new Carry();
    carry.start({ x: 50, y: 100 }, { x: 50, y: 90 });
    const lh = 12;
    // Pointer samples (art px); the grab offset is (0, -10), so the foot is pointer + (0, 10).
    const trace: Pt[] = [
      { x: 50, y: 90 },
      { x: 50, y: 85 },
      { x: 50, y: 75 },
      { x: 50, y: 60 },
      { x: 70, y: 60 },
      { x: 70, y: 100 },
      { x: 70, y: 70 },
    ];
    let g = 100;
    for (const p of trace) {
      carry.move(p);
      carry.step(SNAP, lh, free);
      const y = p.y + 10;
      if (y < g - lh) g = y + lh;
      if (y > g) g = y;
      expect(carry.ground.x).toBeCloseTo(p.x);
      expect(carry.ground.y).toBeCloseTo(g);
      expect(carry.height).toBeCloseTo(g - y);
    }
  });

  it("starts at height 0 and each 1/60 s step covers at most a third of the remaining distance", () => {
    const carry = new Carry();
    carry.start({ x: 0, y: 100 }, { x: 0, y: 90 });
    expect(carry.height).toBe(0);
    carry.move({ x: 0, y: 40 });
    let remaining = 50;
    for (let i = 0; i < 20; i++) {
      carry.step(1 / 60, 100, free);
      const foot = carry.ground.y - carry.height;
      const now = foot - 50;
      expect(remaining - now).toBeLessThanOrEqual(remaining * CARRY_EASE + 1e-9);
      expect(foot).toBeGreaterThanOrEqual(50);
      remaining = now;
    }
  });
});

describe("carry: the leash and the fall", () => {
  it("the ground stays inside the clamp and the slime hangs above it", () => {
    const carry = new Carry();
    const box = (p: Pt): Pt => ({
      x: Math.min(Math.max(p.x, 10), 90),
      y: Math.min(Math.max(p.y, 20), 80),
    });
    carry.start({ x: 50, y: 50 }, { x: 50, y: 40 });
    for (const p of [
      { x: 300, y: 400 },
      { x: -200, y: -300 },
      { x: 50, y: -50 },
    ]) {
      carry.move(p);
      for (let i = 0; i < 80; i++) {
        carry.step(1 / 60, 12, box);
        const { x, y } = carry.ground;
        expect(x).toBeGreaterThanOrEqual(10);
        expect(x).toBeLessThanOrEqual(90);
        expect(y).toBeGreaterThanOrEqual(20);
        expect(y).toBeLessThanOrEqual(80);
        expect(carry.height).toBeGreaterThanOrEqual(0);
        expect(carry.height).toBeLessThanOrEqual(12);
      }
    }
    // Pulled above the region, it hangs liftHeight over the top edge.
    expect(carry.ground.y).toBe(20);
    expect(carry.height).toBeCloseTo(12);
  });

  it("falls from liftHeight to the ground in sqrt(2h/g) seconds, then lands", () => {
    const carry = new Carry();
    carry.start({ x: 0, y: 100 }, { x: 0, y: 100 });
    carry.move({ x: 0, y: 50 });
    carry.step(SNAP, 12, free);
    expect(carry.height).toBeCloseTo(12);
    carry.release();
    const dt = 1 / 120;
    let t = 0;
    let landed = false;
    while (!landed) {
      landed = carry.fall(dt);
      t += dt;
    }
    expect(t).toBeCloseTo(Math.sqrt((2 * 12) / FALL_G), 1);
    expect(carry.height).toBe(0);
    expect(carry.ground.x).toBe(0);
  });
});
