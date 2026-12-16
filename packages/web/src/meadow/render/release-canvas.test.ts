import { describe, expect, it } from "vitest";
import { releaseCanvas } from "./release-canvas.ts";

describe("releaseCanvas (FB-46 S2)", () => {
  it("zeroes the canvas and reports the RGBA bytes freed", () => {
    const canvas = { width: 384, height: 256 };
    expect(releaseCanvas(canvas)).toBe(384 * 256 * 4);
    expect(canvas).toEqual({ width: 0, height: 0 });
    expect(releaseCanvas(canvas)).toBe(0);
  });
});
