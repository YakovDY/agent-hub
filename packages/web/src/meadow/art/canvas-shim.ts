import { PixelBuffer } from "./pixels.ts";

/**
 * `document.createElement("canvas")` for page code run in node: a `PixelBuffer` is itself a
 * canvas-like object (`width`, `height`, `getContext("2d")`), so the art pages' own drawing code
 * composites through the same implementation as the ported art.
 */
export function createCanvasShim(width = 300, height = 150): PixelBuffer {
  return new PixelBuffer(width, height);
}

/** A `document`-like object for `node:vm` runs of the art pages. */
export function createDocumentShim(): { createElement(tag: string): PixelBuffer } {
  return {
    createElement(tag: string): PixelBuffer {
      if (tag !== "canvas") throw new Error(`document shim: only canvas, not ${tag}`);
      return createCanvasShim();
    },
  };
}
