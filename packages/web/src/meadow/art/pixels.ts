/**
 * A pixel buffer with the small slice of the Canvas 2D API the slime art uses (AD-85): no DOM, so
 * the art draws in node. Compositing is unpremultiplied source-over with rounding, one
 * implementation shared by the ported art and the golden run of the art pages' own code.
 */

function parseColor(style: string): [number, number, number, number] {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(style);
  if (hex) {
    let digits = hex[1] as string;
    if (digits.length === 3) digits = [...digits].map((c) => c + c).join("");
    return [
      Number.parseInt(digits.slice(0, 2), 16),
      Number.parseInt(digits.slice(2, 4), 16),
      Number.parseInt(digits.slice(4, 6), 16),
      1,
    ];
  }
  const rgba = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/i.exec(style);
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
  throw new Error(`PixelBuffer: unsupported colour ${style}`);
}

/** A drawing source: a pixel buffer, or anything carrying one (the canvas shim). */
export type PixelSource = PixelBuffer;

export class PixelBuffer {
  data: Uint8ClampedArray;
  #width: number;
  #height: number;
  fillStyle = "#000000";
  globalAlpha = 1;
  /** The clip rectangle (canvas `clip()`), or null; `save` and `restore` stack it. */
  #clip: [number, number, number, number] | null = null;
  #path: [number, number, number, number] | null = null;
  #saved: Array<[number, number, number, number] | null> = [];

  constructor(width = 0, height = 0) {
    this.#width = width;
    this.#height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
  }

  get width(): number {
    return this.#width;
  }

  set width(value: number) {
    this.#width = value;
    this.data = new Uint8ClampedArray(this.#width * this.#height * 4);
  }

  get height(): number {
    return this.#height;
  }

  set height(value: number) {
    this.#height = value;
    this.data = new Uint8ClampedArray(this.#width * this.#height * 4);
  }

  /** Canvas-like access for page code run in node (`canvas.getContext("2d")`). */
  getContext(_kind: string): PixelBuffer {
    return this;
  }

  /** Pixel access of the page's `glowOf` (run in node by the golden script). */
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } {
    const out = new Uint8ClampedArray(w * h * 4);
    for (let j = 0; j < h; j++) {
      const from = ((y + j) * this.#width + x) * 4;
      out.set(this.data.subarray(from, from + w * 4), j * w * 4);
    }
    return { data: out };
  }

  createImageData(
    w: number,
    h: number,
  ): { data: Uint8ClampedArray; width: number; height: number } {
    return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  }

  putImageData(im: { data: Uint8ClampedArray; width: number }, x: number, y: number): void {
    const h = im.data.length / 4 / im.width;
    for (let j = 0; j < h; j++) {
      this.data.set(
        im.data.subarray(j * im.width * 4, (j + 1) * im.width * 4),
        ((y + j) * this.#width + x) * 4,
      );
    }
  }

  save(): void {
    this.#saved.push(this.#clip);
  }

  restore(): void {
    this.#clip = this.#saved.pop() ?? null;
  }

  beginPath(): void {
    this.#path = null;
  }

  /** A rectangle path (only one is kept: the art clips with a single rectangle). */
  rect(x: number, y: number, w: number, h: number): void {
    this.#path = [x, y, x + w, y + h];
  }

  /** Intersects the clip with the current path rectangle. */
  clip(): void {
    const p = this.#path;
    if (p === null) return;
    const c = this.#clip;
    this.#clip =
      c === null
        ? p
        : [Math.max(c[0], p[0]), Math.max(c[1], p[1]), Math.min(c[2], p[2]), Math.min(c[3], p[3])];
  }

  /** The drawable pixel window: the buffer, cut by the clip. */
  #bounds(): [number, number, number, number] {
    const c = this.#clip;
    return c === null
      ? [0, 0, this.#width, this.#height]
      : [
          Math.max(0, c[0]),
          Math.max(0, c[1]),
          Math.min(this.#width, c[2]),
          Math.min(this.#height, c[3]),
        ];
  }

  #blend(offset: number, r: number, g: number, b: number, sa: number): void {
    if (sa <= 0) return;
    const d = this.data;
    const da = (d[offset + 3] as number) / 255;
    const a = sa + da * (1 - sa);
    d[offset] = Math.round((r * sa + (d[offset] as number) * da * (1 - sa)) / a);
    d[offset + 1] = Math.round((g * sa + (d[offset + 1] as number) * da * (1 - sa)) / a);
    d[offset + 2] = Math.round((b * sa + (d[offset + 2] as number) * da * (1 - sa)) / a);
    d[offset + 3] = Math.round(a * 255);
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    const [r, g, b, alpha] = parseColor(this.fillStyle);
    const sa = alpha * this.globalAlpha;
    const win = this.#bounds();
    const x0 = Math.max(win[0], Math.floor(x));
    const y0 = Math.max(win[1], Math.floor(y));
    const x1 = Math.min(win[2], Math.floor(x + w));
    const y1 = Math.min(win[3], Math.floor(y + h));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) this.#blend((py * this.#width + px) * 4, r, g, b, sa);
    }
  }

  clearRect(x: number, y: number, w: number, h: number): void {
    const win = this.#bounds();
    const x0 = Math.max(win[0], Math.floor(x));
    const y0 = Math.max(win[1], Math.floor(y));
    const x1 = Math.min(win[2], Math.floor(x + w));
    const y1 = Math.min(win[3], Math.floor(y + h));
    for (let py = y0; py < y1; py++) {
      const start = (py * this.#width + x0) * 4;
      this.data.fill(0, start, start + (x1 - x0) * 4);
    }
  }

  /** `(src, dx, dy)`, `(src, dx, dy, dw, dh)` or `(src, sx, sy, sw, sh, dx, dy, dw, dh)`. */
  drawImage(src: PixelSource, ...args: number[]): void {
    let sx = 0;
    let sy = 0;
    let sw = src.width;
    let sh = src.height;
    let dx: number;
    let dy: number;
    let dw: number;
    let dh: number;
    if (args.length === 8) {
      [sx, sy, sw, sh, dx, dy, dw, dh] = args as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ];
    } else if (args.length === 4) {
      [dx, dy, dw, dh] = args as [number, number, number, number];
    } else {
      [dx, dy] = args as [number, number];
      dw = sw;
      dh = sh;
    }
    if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) return;
    const sdata = src.data;
    const win = this.#bounds();
    for (let j = 0; j < dh; j++) {
      const py = Math.floor(dy) + j;
      if (py < win[1] || py >= win[3]) continue;
      const srcY = sy + Math.min(sh - 1, Math.floor(((j + 0.5) * sh) / dh));
      if (srcY < 0 || srcY >= src.height) continue;
      for (let i = 0; i < dw; i++) {
        const px = Math.floor(dx) + i;
        if (px < win[0] || px >= win[2]) continue;
        const srcX = sx + Math.min(sw - 1, Math.floor(((i + 0.5) * sw) / dw));
        if (srcX < 0 || srcX >= src.width) continue;
        const so = (srcY * src.width + srcX) * 4;
        const sa = ((sdata[so + 3] as number) / 255) * this.globalAlpha;
        this.#blend(
          (py * this.#width + px) * 4,
          sdata[so] as number,
          sdata[so + 1] as number,
          sdata[so + 2] as number,
          sa,
        );
      }
    }
  }
}
