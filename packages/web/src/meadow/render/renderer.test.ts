import { describe, expect, it } from "vitest";
import { spritePosition } from "./renderer.ts";

const anchor = { ax: 24, ay: 47 };

describe("spritePosition (FB-30)", () => {
  it("lands on whole screen pixels and steps one screen pixel at a time", () => {
    const scale = 3;
    let last = Number.NaN;
    for (let i = 0; i < 100; i++) {
      // Walking at 10 art px/s, one 60 Hz step is 1/6 art px = half a screen px.
      const x = 100 + (i * 10) / 60;
      const p = spritePosition({ x, y: 50, size: 1, lift: 0 }, anchor, scale);
      const screen = p.x * scale;
      expect(Number.isInteger(Math.round(screen * 1e6) / 1e6)).toBe(true);
      if (!Number.isNaN(last)) expect(Math.abs(screen - last)).toBeLessThanOrEqual(1);
      last = screen;
    }
  });

  it("is not snapped to whole art pixels any more", () => {
    const a = spritePosition({ x: 10.34, y: 5, size: 1, lift: 0 }, anchor, 3);
    expect(a.x * 3).toBeCloseTo(Math.round(10.34 * 3) - 24 * 3);
    expect(a.x).not.toBe(Math.round(10.34) - 24);
  });

  it("scales the anchor and the lift by the sprite size (subagents)", () => {
    const size = 2 / 3;
    const p = spritePosition({ x: 40, y: 30, size, lift: 3 }, anchor, 3);
    expect(p.x * 3).toBeCloseTo(120 - 24 * 2);
    expect(p.y * 3).toBeCloseTo(90 - (47 * size + 3) * 3);
  });
});
