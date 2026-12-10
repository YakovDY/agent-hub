import { describe, expect, it } from "vitest";
import { createCanvasShim, createDocumentShim } from "./canvas-shim.ts";
import { PixelBuffer } from "./pixels.ts";

const px = (b: PixelBuffer, x: number, y: number) => [
  ...b.data.slice((y * b.width + x) * 4, (y * b.width + x) * 4 + 4),
];

describe("PixelBuffer", () => {
  it("fills opaque colours in #rgb, #rrggbb (any case) and rgba() forms", () => {
    const b = new PixelBuffer(4, 1);
    b.fillStyle = "#f00";
    b.fillRect(0, 0, 1, 1);
    b.fillStyle = "#00FF00";
    b.fillRect(1, 0, 1, 1);
    b.fillStyle = "rgba(0,0,255,.5)";
    b.fillRect(2, 0, 1, 1);
    expect(px(b, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(px(b, 1, 0)).toEqual([0, 255, 0, 255]);
    expect(px(b, 2, 0)).toEqual([0, 0, 255, 128]);
    expect(px(b, 3, 0)).toEqual([0, 0, 0, 0]);
  });

  it("composites source-over, unpremultiplied, with rounding", () => {
    const b = new PixelBuffer(1, 1);
    b.fillStyle = "#000000";
    b.fillRect(0, 0, 1, 1);
    b.fillStyle = "#ffffff";
    b.globalAlpha = 0.5;
    b.fillRect(0, 0, 1, 1);
    expect(px(b, 0, 0)).toEqual([128, 128, 128, 255]);
  });

  it("clips fills, clears rects and rejects unknown colours", () => {
    const b = new PixelBuffer(2, 2);
    b.fillStyle = "#ffffff";
    b.fillRect(-5, -5, 20, 20);
    b.clearRect(1, 1, 5, 5);
    expect(px(b, 0, 0)).toEqual([255, 255, 255, 255]);
    expect(px(b, 1, 1)).toEqual([0, 0, 0, 0]);
    b.fillStyle = "red";
    expect(() => b.fillRect(0, 0, 1, 1)).toThrow(/unsupported colour/);
  });

  it("draws images at 1:1, scaled with nearest sampling, and from a source rect", () => {
    const src = new PixelBuffer(2, 1);
    src.fillStyle = "#ff0000";
    src.fillRect(0, 0, 1, 1);
    src.fillStyle = "#0000ff";
    src.fillRect(1, 0, 1, 1);
    const dst = new PixelBuffer(4, 2);
    dst.drawImage(src, 0, 0, 4, 2);
    expect(px(dst, 1, 1)).toEqual([255, 0, 0, 255]);
    expect(px(dst, 2, 0)).toEqual([0, 0, 255, 255]);
    const dst2 = new PixelBuffer(2, 1);
    dst2.drawImage(src, 1, 0, 1, 1, 0, 0, 2, 1);
    expect(px(dst2, 0, 0)).toEqual([0, 0, 255, 255]);
    expect(px(dst2, 1, 0)).toEqual([0, 0, 255, 255]);
  });

  it("is its own canvas shim: width and height setters allocate", () => {
    const c = createCanvasShim();
    c.width = 3;
    c.height = 2;
    expect(c.data.length).toBe(24);
    expect(c.getContext("2d")).toBe(c);
    expect(createDocumentShim().createElement("canvas").width).toBe(300);
    expect(() => createDocumentShim().createElement("div")).toThrow();
  });
});
