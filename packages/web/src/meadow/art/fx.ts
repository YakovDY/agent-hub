import { PixelBuffer } from "./pixels.ts";

/** Palette letters of the art page's small status effects, ported verbatim (AD-85). */
export const PAL: Readonly<Record<string, string>> = {
  k: "#2b1b3d",
  w: "#fff",
  y: "#ffd23f",
  r: "#e5484d",
  R: "#a52a30",
  b: "#8fd3ff",
  B: "#2f7fd1",
  g: "#c5ccd3",
  G: "#7d8791",
  D: "#39404a",
  p: "#ff8fb1",
  n: "#8a5a33",
  e: "#6bd66b",
  o: "#ff9a3c",
  l: "#e9f4ff",
  s: "#ffd3a8",
  // Round 5 (`slime-animations-5.html`): the dusty-rose cross of the tool-error animation.
  m: "#b98a86",
  // Rounds 6 and 7 (`slime-animations-6.html`, `-7.html`): the waiting-on-background props.
  t: "#2f8a3a",
  N: "#5b3a1e",
  h: "#d9a441",
  H: "#8a6420",
  z: "#8fd3ff",
  Z: "#e9f4ff",
  d: "#c8b79a",
};

const DIGITS = ["010110010010111", "111001111100111", "111001011001111", "101101111001001"];

/** A grid of `w`×`h` cells where `f(x, y)` gives a palette letter ("" or false for empty). */
const G = (
  w: number,
  h: number,
  f: (x: number, y: number) => string | false | undefined,
): string[] =>
  Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => f(x, y) || ".").join(""));
const ci = (x: number, y: number, cx: number, cy: number, r: number): boolean =>
  Math.hypot(x - cx, y - cy) <= r;
const DG = DIGITS.map((s) =>
  [0, 1, 2, 3, 4].map((r) =>
    s
      .slice(r * 3, r * 3 + 3)
      .replace(/1/g, "w")
      .replace(/0/g, "."),
  ),
);

/** Sprite row generators; the argument is a string or number as in the page (`+arg` parses it). */
export const SPR: Record<string, (arg: string | number) => string[]> = {
  sweat: () => [".B.", "BbB", "BbB", ".B."],
  // Half size (art round 4, `SPR.z2`): 3x3 and 4x4 instead of 5x5 and 7x7.
  z: (n) => (+n ? ["wwww", "..w.", ".w..", "wwww"] : ["www", ".w.", "www"]),
  bang: () => [
    "..yyyy..",
    ".yyrryy.",
    ".yyrryy.",
    ".yyrryy.",
    ".yyyyyy.",
    ".yyrryy.",
    ".yyyyyy.",
    "..yyyy..",
    "...yy...",
  ],
  bang2: () => ["rr", "rr", "rr", "rr", "..", "rr"],
  qm: () => [".ooo.", "o...o", "....o", "...o.", "..o..", ".....", "..o.."],
  gear: (a) => {
    const ph = Number(String(a).charAt(0));
    const c = String(a)[1] as string;
    return G(9, 9, (x, y) => {
      const d = Math.hypot(x - 4, y - 4);
      if (d <= 1.2) return "";
      if (d <= 3.3) return c;
      if (d <= 4.6)
        return Math.cos(4 * Math.atan2(y - 4, x - 4) + (ph * Math.PI) / 8) > 0.3 ? c : "";
      return "";
    });
  },
  mag: () =>
    G(10, 10, (x, y) => {
      const d = Math.hypot(x - 3.5, y - 3.5);
      if (d <= 2.6) return "l";
      if (d <= 3.7) return "o";
      if (Math.abs(x - y) <= 1 && x >= 6 && y >= 6) return "n";
      return "";
    }),
  pencil: () =>
    G(9, 9, (x, y) => {
      const s = x + y;
      if (s !== 8 && s !== 9) return "";
      if (x <= 1) return "n";
      if (x >= 7) return "p";
      return s === 8 ? "y" : "o";
    }),
  spark: (n) =>
    +n === 0
      ? ["y"]
      : +n === 1
        ? [".y.", "yyy", ".y."]
        : G(5, 5, (x, y) => (x === 2 || y === 2) && (x === 2 && y === 2 ? "w" : "y")),
  puff: (r) =>
    G(2 * +r + 1, 2 * +r + 1, (x, y) => ci(x, y, +r, +r, +r + 0.3) && (y < +r ? "g" : "G")),
  bulb: (on) =>
    G(7, 9, (x, y) =>
      y < 7
        ? ci(x, y, 3, 3, 3.2) && (+on ? "y" : "l")
        : y === 7
          ? x >= 2 && x <= 4 && "G"
          : x === 3 && "G",
    ),
  kbd: (hi) =>
    G(15, 6, (x, y) => {
      if (y === 5) return "G";
      if (y === 2 || x % 3 === 2) return "g";
      return Math.floor(x / 3) + (y >= 3 ? 5 : 0) === +hi ? "y" : "w";
    }),
  paper: (n) =>
    G(11, 13, (x, y) => {
      if (y >= 3 && y <= 11 && y % 2 === 1 && x >= 2 && x <= 8) return (y - 3) / 2 < +n ? "B" : "g";
      return "w";
    }),
  term: (a) => {
    const [n, c] = String(a).split(",").map(Number) as [number, number];
    return G(15, 11, (x, y) => {
      if (y === 0) return "g";
      if (y === 8 && x >= 2 && x <= 12) return x - 2 < n ? "e" : "G";
      if ((x === 2 && y === 3) || (x === 3 && y === 4) || (x === 2 && y === 5)) return "e";
      if (c && x >= 5 && x <= 6 && y >= 4 && y <= 5) return "e";
      return "D";
    });
  },
  siren: (on) =>
    G(9, 8, (x, y) =>
      y >= 6 ? x >= 1 && x <= 7 && "G" : ci(x, y, 4, 5.5, 5) && (+on ? "r" : "R"),
    ),
  hand: (c) =>
    +c
      ? ["..wwww..", "..wwww..", ".ssssss.", "ssssssss", ".ssssss.", "..ssss.."]
      : ["..wwww..", "..wwww..", ".ssssss.", "ssssssss", ".ssssss.", ".s.s.s.."],
  cloud: (n) =>
    G(17, 13, (x, y) => {
      if (
        ci(x, y, 5, 6, 3.6) ||
        ci(x, y, 9, 4.5, 4.3) ||
        ci(x, y, 13, 6, 3.6) ||
        (y >= 5 && y <= 8 && x >= 5 && x <= 13)
      ) {
        const ds = [
          [5, 6],
          [9, 5],
          [13, 6],
        ] as const;
        for (let j = 0; j < +n; j++) {
          const d = ds[j] as readonly [number, number];
          if ((x === d[0] || x === d[0] + 1) && (y === d[1] || y === d[1] + 1)) return "k";
        }
        return "w";
      }
      if (ci(x, y, 3, 10.5, 1.4) || ci(x, y, 1, 12, 0.8)) return "w";
      return "";
    }),
  xmark: () => G(5, 5, (x, y) => (x === y || x + y === 4) && "r"),
  check: () =>
    G(
      7,
      5,
      (x, y) =>
        [
          [0, 2],
          [1, 3],
          [2, 4],
          [3, 3],
          [4, 2],
          [5, 1],
          [6, 0],
        ].some((p) => p[0] === x && p[1] === y) && "e",
    ),
  warn: () =>
    G(9, 8, (x, y) => {
      const hw = 0.6 + y * 0.55;
      if (Math.abs(x - 4) > hw) return "";
      return x === 4 && ((y >= 2 && y <= 4) || y === 6) ? "r" : "y";
    }),
  bfly: (f) => (+f ? [".....", ".pnp.", "ppnpp", "p.n.p"] : ["p.n.p", "ppnpp", ".pnp.", "....."]),
  bub: (r) =>
    G(
      2 * +r + 1,
      2 * +r + 1,
      (x, y) =>
        ci(x, y, +r, +r, +r + 0.3) &&
        (x === Math.round(+r * 0.6) && y === Math.round(+r * 0.6) ? "w" : "b"),
    ),
  moon: () => G(7, 7, (x, y) => ci(x, y, 3, 3, 3.2) && !ci(x, y, 4.8, 2.4, 2.8) && "y"),
  glyph: (j) => DG[+j % 3] as string[],
  // Round 5 sprite: the muted cross of the tool-error animation (`oops`).
  xm: () => G(7, 7, (x, y) => (x === y || x + y === 6) && "m"),
  // Round 3 sprite (`slime-animations-3.html`): a fluffy cloud without a tail, for the appear.
  cl2: () =>
    G(21, 11, (x, y) => {
      const inn =
        ci(x, y, 5, 6.5, 3.8) ||
        ci(x, y, 10, 4.8, 4.7) ||
        ci(x, y, 15.5, 6.5, 3.8) ||
        (y >= 6 && y <= 8 && x >= 4 && x <= 16);
      if (!inn) return "";
      return y <= 4 ? "w" : y <= 6 ? "l" : "g";
    }),
  // Round 2 sprite (`slime-animations-2.html`): the hourglass of the silent subagent.
  hglass: (n) => {
    const t = [3, 2, 1, 0][+n] as number;
    const b = 3 - t;
    return G(7, 9, (x, y) => {
      if (y === 0 || y === 8) return "n";
      const h = y <= 4 ? 4 - y : y - 4;
      const d = Math.abs(x - 3);
      if (d === h) return "l";
      if (d < h) {
        if (y < 4 && y >= 4 - t) return "y";
        if (y > 4 && y > 8 - b) return "y";
        return "";
      }
      if (y === 4 && d === 0) return "y";
      return "";
    });
  },
};

const fxCache = new Map<string, PixelBuffer>();

/** One effect sprite with a 1 px outline, cached by name and argument (the page's `fxSprite`). */
export function fxSprite(name: string, arg: string | number): PixelBuffer {
  const key = `${name}|${arg}`;
  const hit = fxCache.get(key);
  if (hit) return hit;
  const c = outlined((SPR[name] as (a: string | number) => string[])(arg));
  fxCache.set(key, c);
  return c;
}

/** A sprite from literal palette rows (rounds 6 and 7: the page's `SPR.raw`), cached by its rows. */
export function fxRows(rows: readonly string[]): PixelBuffer {
  const key = `raw|${rows.join("/")}`;
  const hit = fxCache.get(key);
  if (hit) return hit;
  const c = outlined(rows);
  fxCache.set(key, c);
  return c;
}

function outlined(rows: readonly string[]): PixelBuffer {
  const h = rows.length;
  const w = (rows[0] as string).length;
  const c = new PixelBuffer(w + 2, h + 2);
  c.fillStyle = PAL.k as string;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if ((rows[y] as string)[x] !== ".") {
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          c.fillRect(x + 1 + dx, y + 1 + dy, 1, 1);
        }
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ch = (rows[y] as string)[x] as string;
      if (ch !== ".") {
        c.fillStyle = PAL[ch] as string;
        c.fillRect(x + 1, y + 1, 1, 1);
      }
    }
  }
  return c;
}
