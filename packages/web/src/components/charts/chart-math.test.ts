import { describe, expect, it } from "vitest";
import {
  areaPath,
  barLayout,
  barPath,
  columnPath,
  columnRects,
  linePath,
  lineScales,
  nearestIndex,
  niceTicks,
  segmentLayout,
  segmentRects,
  spreadLabels,
  stepIndex,
} from "./chart-math.ts";

describe("niceTicks", () => {
  it("covers the max with at most four ticks, zero first", () => {
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(3.4)).toEqual([0, 2, 4]);
    expect(niceTicks(97)).toEqual([0, 50, 100]);
    expect(niceTicks(0.42)).toEqual([0, 0.2, 0.4, 0.6]);
    for (const max of [1, 7, 12.5, 99, 160, 1234]) {
      const ticks = niceTicks(max);
      expect(ticks.length).toBeLessThanOrEqual(4);
      expect(ticks[0]).toBe(0);
      expect(ticks[ticks.length - 1] as number).toBeGreaterThanOrEqual(max);
    }
  });
});

describe("bar layout", () => {
  it("scales rows to the largest total and stacks segments", () => {
    const [a, b] = barLayout([[3, 1], [2]]);
    expect(a).toEqual([
      { start: 0, width: 75 },
      { start: 75, width: 25 },
    ]);
    expect(b).toEqual([{ start: 0, width: 50 }]);
  });

  it("uses a fixed max for meters and never overflows", () => {
    expect(barLayout([[97.5]], 100)[0]).toEqual([{ start: 0, width: 97.5 }]);
    expect(barLayout([[150]], 100)[0]).toEqual([{ start: 0, width: 100 }]);
    expect(barLayout([[0, 0]])[0]?.every((s) => s.width === 0)).toBe(true);
  });

  it("splits one whole into shares", () => {
    expect(segmentLayout([142, 38]).map((s) => Math.round(s.width))).toEqual([79, 21]);
    expect(segmentLayout([0, 0])).toEqual([
      { start: 0, width: 0 },
      { start: 0, width: 0 },
    ]);
  });

  it("leaves a 2 px gap before the next segment and rounds only the data end", () => {
    const rects = segmentRects(
      [
        { start: 0, width: 50 },
        { start: 50, width: 0 },
        { start: 50, width: 50 },
      ],
      200,
    );
    expect(rects).toEqual([
      { index: 0, x: 0, width: 98, rounded: false },
      { index: 2, x: 100, width: 100, rounded: true },
    ]);
    expect(barPath(0, 100, 12, 4, false)).not.toContain("A");
    expect(barPath(0, 100, 12, 4, true)).toContain("A4 4");
  });
});

describe("line layout", () => {
  const options = {
    width: 200,
    height: 100,
    margin: { top: 10, right: 20, bottom: 10, left: 20 },
    t0: 0,
    t1: 1000,
    yMax: 4,
    gapMs: 150,
  };

  it("maps time and value into the plot", () => {
    const { x, y, baseline } = lineScales(options);
    expect(x(0)).toBe(20);
    expect(x(1000)).toBe(180);
    expect(x(500)).toBe(100);
    expect(y(0)).toBe(90);
    expect(y(4)).toBe(10);
    expect(y(99)).toBe(10);
    expect(baseline).toBe(90);
  });

  it("breaks the line at a hole and closes each area down to the baseline", () => {
    const points = [
      { t: 0, v: 0 },
      { t: 100, v: 2 },
      { t: 600, v: 4 },
    ];
    expect(linePath(points, options).match(/M/g)).toHaveLength(2);
    expect(areaPath(points, options).match(/Z/g)).toHaveLength(2);
    expect(areaPath(points, options)).toContain("L36 90");
  });

  it("168 hourly points over a week stay inside the plot width", () => {
    const week = 7 * 86_400_000;
    const wide = { ...options, width: 288, t1: week, gapMs: 5_400_000 };
    const points = Array.from({ length: 168 }, (_, i) => ({ t: i * 3_600_000, v: i % 5 }));
    const xs = [...linePath(points, wide).matchAll(/[ML]([\d.]+) /g)].map((m) => Number(m[1]));
    expect(xs).toHaveLength(168);
    expect(Math.max(...xs)).toBeLessThanOrEqual(288 - 20);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(20);
  });

  it("finds the nearest point and spreads end labels", () => {
    expect(nearestIndex([10, 50, 90], 60)).toBe(1);
    expect(nearestIndex([], 5)).toBe(-1);
    expect(spreadLabels([50, 52], 13, 0, 100)).toEqual([50, 63]);
    expect(spreadLabels([99, 100], 13, 0, 100)).toEqual([87, 100]);
    expect(spreadLabels([80, 20], 13, 0, 100)).toEqual([80, 20]);
  });
});

describe("stepIndex (keyboard)", () => {
  it("steps with the arrows, jumps with Home and End, clears on Escape", () => {
    expect(stepIndex(null, "ArrowRight", 3)).toBe(0);
    expect(stepIndex(0, "ArrowRight", 3)).toBe(1);
    expect(stepIndex(2, "ArrowRight", 3)).toBe(2);
    expect(stepIndex(1, "ArrowLeft", 3)).toBe(0);
    expect(stepIndex(0, "ArrowLeft", 3)).toBe(0);
    expect(stepIndex(null, "ArrowLeft", 3)).toBe(2);
    expect(stepIndex(1, "Home", 3)).toBe(0);
    expect(stepIndex(1, "End", 3)).toBe(2);
    expect(stepIndex(1, "Escape", 3)).toBeNull();
    expect(stepIndex(1, "a", 3)).toBe(1);
    expect(stepIndex(null, "ArrowRight", 0)).toBeNull();
  });
});

describe("stacked columns", () => {
  const y = (v: number) => 100 - v * 10;

  it("stacks parts bottom-up with a 2 px gap, skips empty parts, rounds only the top", () => {
    const rects = columnRects([3, 0, 2, 1], y);
    expect(rects.map((r) => r.index)).toEqual([0, 2, 3]);
    expect(rects[0]).toMatchObject({ y: 70, height: 30, rounded: false });
    expect(rects[1]).toMatchObject({ y: 50, height: 18, rounded: false });
    expect(rects[2]).toMatchObject({ y: 40, height: 8, rounded: true });
    expect(columnRects([0, 0, 0], y)).toEqual([]);
  });

  it("draws a square part and a part rounded at its data end", () => {
    expect(columnPath(10, 40, 20, 30, 4, false)).toBe("M10 70V40H30V70Z");
    expect(columnPath(10, 40, 20, 30, 4, true)).toContain("A4 4 0 0 1");
  });
});
