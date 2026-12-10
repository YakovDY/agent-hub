import { describe, expect, it } from "vitest";
import { BUILT } from "./frames.ts";
import type { Kit } from "./kit.ts";
import { VARIANTS } from "./variants.ts";

/** The dots the think animation's cloud shows at each frame: the `fx("cloud", n, ...)` argument. */
function cloudDots(draw: (A: Kit, i: number) => void, count: number): Array<string | number> {
  const out: Array<string | number> = [];
  for (let i = 0; i < count; i++) {
    const kit = {
      cx: 27,
      gy: 53,
      R: 9,
      slime: () => ({ x: 27, y: 53, top: 38, topx: 27 }),
      fx: (name: string, arg: string | number) => {
        if (name === "cloud") out.push(arg);
      },
    } as unknown as Kit;
    draw(kit, i);
  }
  return out;
}

describe("think variant 1 cloud dots (FB-38)", () => {
  it("cycles 0, 1, 2, 3, 2, 1 and then repeats", () => {
    const spec = VARIANTS.think[0] as (typeof VARIANTS.think)[number];
    expect(spec).toBe(BUILT.think);
    expect(spec.count).toBe(6);
    expect(spec.fps).toBe(5);
    expect(cloudDots(spec.draw, spec.count)).toEqual([0, 1, 2, 3, 2, 1]);
    // The loop wraps from the last frame (1 dot) to the first (none): every step is one dot.
    expect(
      cloudDots(spec.draw, spec.count).map((d, i, a) =>
        Math.abs(Number(d) - Number(a[(i + 1) % a.length])),
      ),
    ).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it("variant 2, the bulb, is untouched and draws no cloud", () => {
    const spec = VARIANTS.think[1] as (typeof VARIANTS.think)[number];
    expect(spec.count).toBe(8);
    expect(spec.fps).toBe(5);
    expect(spec.page).toEqual({ id: "think", variant: 1 });
    expect(cloudDots(spec.draw, spec.count)).toEqual([]);
  });
});
