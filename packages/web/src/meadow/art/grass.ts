import { PixelBuffer } from "./pixels.ts";

/** The meadow ground of `slime-animations-1.html`: same arithmetic and order, seed passed in (the page's was 7). */
export function grass(w: number, h: number, seed = 7): PixelBuffer {
  let s = seed;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  const g = new PixelBuffer(w, h);
  g.fillStyle = "#93cd68";
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < (w * h) / 90; i++) {
    const x = (rnd() * w) | 0;
    const y = (rnd() * h) | 0;
    g.fillStyle = rnd() < 0.5 ? "#7fbd58" : "#a6da79";
    g.fillRect(x, y, 2, 1);
    if (rnd() < 0.4) {
      g.fillRect(x - 1, y - 1, 1, 1);
      g.fillRect(x + 2, y - 1, 1, 1);
    }
  }
  for (let i = 0; i < (w * h) / 1500; i++) {
    const x = (rnd() * w) | 0;
    const y = (rnd() * h) | 0;
    g.fillStyle = rnd() < 0.5 ? "#fff" : "#ffe27a";
    g.fillRect(x - 1, y, 3, 1);
    g.fillRect(x, y - 1, 1, 3);
    g.fillStyle = "#e79a2c";
    g.fillRect(x, y, 1, 1);
  }
  return g;
}
