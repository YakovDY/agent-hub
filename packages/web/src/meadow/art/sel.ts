import type { Kit } from "./kit.ts";

/**
 * The sparks of the "Selected" pick, `slime-animations-1.html` group `sel` variant 2 "Сяйво з
 * іскрами", verbatim (FB-14). The glow itself is drawn by the slime calls; the kit passes it in.
 */
export function selSparks(A: Kit, i: number): void {
  for (const [dx, h, k] of [
    [-1.2, 0.3, 0],
    [1.25, 0.4, 1],
    [-0.8, 1.2, 2],
    [0.95, 1.5, 3],
  ] as const) {
    A.fx("spark", [0, 1, 2, 1][(i + k) % 4] as number, A.cx + dx * A.R, A.gy - h * A.R);
  }
}
