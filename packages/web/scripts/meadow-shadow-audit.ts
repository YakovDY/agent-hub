/**
 * FB-55 audit: bakes every row of the plain main and subagent atlases (shape 0, one colour) and
 * checks, per frame, whether the soft ground shadow (`kit.shadow`, rgba 28,60,30) is visible.
 * Writes a contact sheet PNG (frame by frame; an orange dotted line marks the ground point, a bar
 * under each frame is green with a shadow and red without) and, optionally, a JSON summary.
 *
 * The first cell of every row carries the row's number (its position in the summary JSON).
 *
 * Usage: node packages/web/scripts/meadow-shadow-audit.ts <out.png> [summary.json] [row-regex]
 *   row-regex: only rows whose `kind|id.variant` matches are drawn (numbers keep their full-run value).
 */
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { type AtlasKind, bakeAtlas, rowsOf } from "../src/meadow/art/bake.ts";
import { CELL } from "../src/meadow/art/kit.ts";

const SCALE = 2;
const PAD = 2;
const COLS = 20;
const BG = [214, 232, 190];

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc = (b: Buffer): number => {
  let c = 0xffffffff;
  for (const x of b) c = (crcTable[(c ^ x) & 255] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, sum]);
};
const png = (w: number, h: number, rgb: Uint8Array): Buffer => {
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, y * w * 3, w * 3).copy(raw, y * stride + 1);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

/** Visible shadow pixels in a cell: the shadow's own colour at its own alpha (a sprite over it hides it). */
const shadowPixels = (rgba: Uint8ClampedArray, aw: number, x0: number, y0: number): number => {
  let n = 0;
  for (let y = y0; y < y0 + CELL.h; y++) {
    for (let x = x0; x < x0 + CELL.w; x++) {
      const i = (y * aw + x) * 4;
      const a = rgba[i + 3] as number;
      if (
        a > 0 &&
        a < 110 &&
        Math.abs((rgba[i] as number) - 28) < 8 &&
        Math.abs((rgba[i + 1] as number) - 60) < 8 &&
        Math.abs((rgba[i + 2] as number) - 30) < 8
      )
        n++;
    }
  }
  return n;
};

interface Cell {
  rgba: Uint8ClampedArray;
  n: number;
}
const kinds: AtlasKind[] = ["main", "sub"];
const summary: Array<{ kind: string; row: string; frames: number; shadow: number[] }> = [];
const rowsOut: Cell[][] = [];
const rowNos: number[] = [];
const [outPng, outJson, only] = process.argv.slice(2);
const pick = only === undefined ? null : new RegExp(only);
for (const kind of kinds) {
  const spec = { shape: 0, color: "#4fb36a", translucency: 10, size: kind } as const;
  const atlas = bakeAtlas(spec);
  for (const p of rowsOf(spec)) {
    const row = atlas.anims[`${p.id}.${p.v}`];
    if (row === undefined) continue;
    const cells = row.cells.map(([x, y]) => {
      const rgba = new Uint8ClampedArray(CELL.w * CELL.h * 4);
      for (let r = 0; r < CELL.h; r++) {
        const from = ((y + r) * atlas.width + x) * 4;
        rgba.set(atlas.rgba.subarray(from, from + CELL.w * 4), r * CELL.w * 4);
      }
      return { rgba, n: shadowPixels(atlas.rgba, atlas.width, x, y) };
    });
    summary.push({
      kind,
      row: `${p.id}.${p.v}`,
      frames: cells.length,
      shadow: cells.map((c) => c.n),
    });
    if (pick === null || pick.test(`${kind}|${p.id}.${p.v}`)) {
      rowsOut.push(cells);
      rowNos.push(summary.length - 1);
    }
  }
}

const DIGITS = [
  "111101101101111",
  "010110010010111",
  "111001111100111",
  "111001111001111",
  "101101111001001",
  "111100111001111",
  "111100111101111",
  "111001001001001",
  "111101111101111",
  "111101111001111",
];
const cw = CELL.w * SCALE + PAD;
const ch = CELL.h * SCALE + PAD + 6;
const lines = rowsOut.reduce((n, r) => n + Math.ceil(r.length / COLS), 0);
const W = COLS * cw;
const H = lines * ch;
const out = new Uint8Array(W * H * 3);
for (let i = 0; i < W * H; i++) out.set(BG, i * 3);
let line = 0;
for (const [r, cells] of rowsOut.entries()) {
  cells.forEach((c, i) => {
    const ox = (i % COLS) * cw;
    const oy = (line + Math.floor(i / COLS)) * ch;
    for (let y = 0; y < CELL.h * SCALE; y++) {
      for (let x = 0; x < CELL.w * SCALE; x++) {
        const s = (Math.floor(y / SCALE) * CELL.w + Math.floor(x / SCALE)) * 4;
        const a = (c.rgba[s + 3] as number) / 255;
        const o = ((oy + y) * W + ox + x) * 3;
        for (let k = 0; k < 3; k++)
          out[o + k] = Math.round((c.rgba[s + k] as number) * a + (out[o + k] as number) * (1 - a));
      }
    }
    for (let x = 0; x < CELL.w * SCALE; x += 4)
      out.set([255, 140, 0], ((oy + CELL.gy * SCALE) * W + ox + x) * 3);
    if (i === 0) {
      [...String(rowNos[r])].forEach((d, k) => {
        (DIGITS[Number(d)] as string).split("").forEach((bit, j) => {
          if (bit === "1")
            for (let q = 0; q < 4; q++)
              out.set(
                [200, 0, 160],
                ((oy + 2 + Math.floor(j / 3) * 2 + (q >> 1)) * W +
                  ox +
                  2 +
                  (k * 4 + (j % 3)) * 2 +
                  (q & 1)) *
                  3,
              );
        });
      });
    }
    const col = c.n > 0 ? [60, 170, 60] : [220, 30, 30];
    for (let y = CELL.h * SCALE + 1; y < CELL.h * SCALE + 5; y++)
      for (let x = 0; x < CELL.w * SCALE; x++) out.set(col, ((oy + y) * W + ox + x) * 3);
  });
  line += Math.ceil(cells.length / COLS);
}
if (outPng === undefined) throw new Error("usage: meadow-shadow-audit.ts <out.png> [summary.json]");
writeFileSync(outPng, png(W, H, out));
if (outJson !== undefined) writeFileSync(outJson, JSON.stringify(summary, null, 1));
console.log(`${W}x${H}, ${rowsOut.length} rows`);
