/** Colour maths of `slime-animations-1.html`, ported verbatim (AD-85). */

export const rgb = (h: string): number[] =>
  [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16));

export const mix = (a: string, b: string, k: number): string => {
  const x = rgb(a);
  const y = rgb(b);
  return `#${x
    .map((v, i) =>
      Math.round(v + ((y[i] as number) - v) * k)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
};

export interface Ramp {
  line: string;
  low: string;
  mid: string;
  high: string;
  shine: string;
}

export const ramp = (c: string): Ramp => ({
  line: mix(c, "#170d2e", 0.66),
  low: mix(c, "#2a1850", 0.36),
  mid: c,
  high: mix(c, "#fff3c9", 0.36),
  shine: mix(c, "#ffffff", 0.86),
});

/** Eye colour of every face; stays fully opaque at any translucency. */
export const EYE = "#1b1030";
