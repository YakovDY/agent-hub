/** A project colour as text: `#RRGGBB` and its three channels (FB-71, FB-114). */

export type Rgb = readonly [number, number, number];

/** Accepts any case; the core stores upper-case `#RRGGBB`. */
export function isHexColor(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value);
}

export function hexToRgb(hex: string): Rgb | null {
  if (!isHexColor(hex)) return null;
  const at = (from: number) => Number.parseInt(hex.slice(from, from + 2), 16);
  return [at(1), at(3), at(5)];
}

/** Upper-case `#RRGGBB` of three channels, each already a whole number from 0 to 255. */
export function rgbToHex(rgb: Rgb): string {
  return `#${rgb.map((n) => n.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

/** A finished channel as typed: a whole number from 0 to 255; anything else is null. */
export function parseChannel(text: string): number | null {
  if (!/^\d{1,3}$/.test(text)) return null;
  const value = Number(text);
  return value <= 255 ? value : null;
}

/** What a left channel field means: a number is rounded into 0–255, anything else is null. */
export function clampChannel(text: string): number | null {
  if (!/^\s*-?\d+([.,]\d+)?\s*$/.test(text)) return null;
  const value = Math.round(Number(text.trim().replace(",", ".")));
  return Math.min(255, Math.max(0, value));
}

/** `hex` with one channel replaced; `hex` must be a valid colour. */
export function withChannel(hex: string, index: number, value: number): string {
  const rgb = hexToRgb(hex) ?? [0, 0, 0];
  return rgbToHex([
    index === 0 ? value : rgb[0],
    index === 1 ? value : rgb[1],
    index === 2 ? value : rgb[2],
  ]);
}
