import { describe, expect, it } from "vitest";
import { EYE, ramp } from "./palette.ts";
import { sprite } from "./sprite.ts";

const COLOR = "#46A758";

function classes(translucency: number) {
  const s = sprite(0, 9, { eye: "open", mouth: "smile" }, COLOR, translucency);
  const alphas = new Set<number>();
  const line = ramp(COLOR).line;
  const lineRgb = [1, 3, 5].map((i) => Number.parseInt(line.slice(i, i + 2), 16));
  let linePixels = 0;
  let eyePixels = 0;
  for (let i = 0; i < s.data.length; i += 4) {
    const a = s.data[i + 3] as number;
    if (a === 0) continue;
    alphas.add(a);
    const rgb = [s.data[i], s.data[i + 1], s.data[i + 2]];
    if (rgb.every((v, k) => v === lineRgb[k])) {
      linePixels++;
      expect(a).toBe(255);
    }
    if (rgb[0] === 0x1b && rgb[1] === 0x10 && rgb[2] === 0x30) {
      eyePixels++;
      expect(a).toBe(255);
    }
  }
  return { alphas, linePixels, eyePixels };
}

describe("body translucency (AD-85)", () => {
  it("is 255 at 0% and round(255 x (1 - t/100)) otherwise; outline and eyes stay opaque", () => {
    expect(EYE).toBe("#1b1030");
    for (const [t, body] of [
      [0, 255],
      [10, 230],
      [60, 102],
    ] as const) {
      const { alphas, linePixels, eyePixels } = classes(t);
      expect(alphas.has(body)).toBe(true);
      expect(alphas.has(255)).toBe(true);
      expect(linePixels).toBeGreaterThan(0);
      expect(eyePixels).toBeGreaterThan(0);
      // Only the body alpha and fully opaque pixels occur.
      expect([...alphas].filter((a) => a !== 255 && a !== body)).toEqual([]);
    }
  });
});
