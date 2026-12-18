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

  it("variant 2, the bulb, keeps its count and speed and draws no cloud", () => {
    const spec = VARIANTS.think[1] as (typeof VARIANTS.think)[number];
    expect(spec.count).toBe(8);
    expect(spec.fps).toBe(5);
    expect(spec.page).toEqual({ id: "think", variant: 1 });
    expect(cloudDots(spec.draw, spec.count)).toEqual([]);
  });
});

/** What a bulb frame draws: the bulb's lit flag, the sparks, and the slime's eye and mouth. */
function bulbFrames(spec: (typeof VARIANTS.think)[number]) {
  return Array.from({ length: spec.count }, (_, i) => {
    const seen = { bulb: [] as number[], sparks: 0, eye: "", mouth: "", sh: 1, dy: 0 };
    const kit = {
      cx: 27,
      gy: 53,
      R: 9,
      slime: (call: { eye?: string; mouth?: string; sh?: number; dy?: number }) => {
        Object.assign(seen, {
          eye: call.eye,
          mouth: call.mouth,
          sh: call.sh ?? 1,
          dy: call.dy ?? 0,
        });
        return { x: 27, y: 53, top: 38, topx: 27 };
      },
      fx: (name: string, arg: number) => {
        if (name === "bulb") seen.bulb.push(arg);
        if (name === "spark") seen.sparks++;
      },
    } as unknown as Kit;
    spec.draw(kit, i);
    return seen;
  });
}

describe("think variant 2, the bulb, split in two (FB-92)", () => {
  const loop = VARIANTS.think[1] as (typeof VARIANTS.think)[number];
  const out = VARIANTS["think-out"][0] as (typeof VARIANTS.think)[number];

  it("the loop never lights the bulb and never shows joy: eyes sweep, flat mouth, body at rest", () => {
    expect(loop.count).toBe(8);
    expect(loop.fps).toBe(5);
    for (const f of bulbFrames(loop)) {
      expect(f.bulb).toEqual([0]);
      expect(f.sparks).toBe(0);
      expect(f.eye).not.toBe("happy");
      expect(f.mouth).toBe("flat");
      expect(f.sh).toBe(1);
      expect(f.dy).toBe(0);
    }
    expect(bulbFrames(loop).map((f) => f.eye)).toEqual([
      "left",
      "left",
      "left",
      "up",
      "right",
      "right",
      "right",
      "up",
    ]);
  });

  it("the loop wraps without a jump: it ends looking up and starts looking left", () => {
    const eyes = bulbFrames(loop).map((f) => f.eye);
    expect(eyes.at(-1)).toBe("up");
    expect(eyes[0]).toBe("left");
  });

  it("the exit lights the bulb in every frame with happy eyes and an open mouth, then sparks", () => {
    expect(out.count).toBe(5);
    expect(out.fps).toBe(5);
    const frames = bulbFrames(out);
    for (const f of frames) {
      expect(f.bulb).toEqual([1]);
      expect(f.eye).toBe("happy");
      expect(f.mouth).toBe("open");
    }
    // The hop first (frame 5 of the old loop), then the two spark frames twice, held on the last.
    expect(frames.map((f) => f.dy)).toEqual([0.1, 0, 0, 0, 0]);
    expect(frames.map((f) => f.sparks)).toEqual([0, 3, 3, 3, 3]);
  });
});
