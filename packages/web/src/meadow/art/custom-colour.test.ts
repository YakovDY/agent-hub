import { describe, expect, it } from "vitest";
import { bakeAtlas } from "./bake.ts";
import { ramp, rgb } from "./palette.ts";

/** FB-71: a project colour may be any `#RRGGBB`; the ramp and the atlas derive from that one base. */
describe("an arbitrary project colour (FB-71)", () => {
  const luma = (h: string) => {
    const [r, g, b] = rgb(h) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  it("derives a valid, ordered ramp for any base, extremes included", () => {
    for (const base of ["#000000", "#FFFFFF", "#7A3CE1", "#FF00FF", "#13C26B", "#808080"]) {
      const r = ramp(base);
      for (const c of Object.values(r)) expect(c, base).toMatch(/^#[0-9a-f]{6}$/i);
      expect(r.mid).toBe(base);
      expect(luma(r.line), base).toBeLessThan(luma(r.high));
      expect(luma(r.low), base).toBeLessThanOrEqual(luma(r.high));
    }
  });

  it("keeps the outline apart from the body for near-black and near-white bases", () => {
    // Near-white keeps a clear outline; near-black falls back on the lighter shine and highlight.
    expect(luma(ramp("#FFFFFF").mid) - luma(ramp("#FFFFFF").line)).toBeGreaterThan(100);
    expect(luma(ramp("#000000").shine) - luma(ramp("#000000").mid)).toBeGreaterThan(100);
  });

  it("bakes an atlas of the same size as a preset colour, with a drawn body", () => {
    const preset = bakeAtlas({ shape: 0, color: "#0090FF", translucency: 10 });
    for (const color of ["#7A3CE1", "#000000", "#FFFFFF"]) {
      const atlas = bakeAtlas({ shape: 0, color, translucency: 10 });
      expect([atlas.width, atlas.height], color).toEqual([preset.width, preset.height]);
      expect(
        atlas.rgba.some((v, i) => i % 4 === 3 && v > 0),
        color,
      ).toBe(true);
    }
  });
});
