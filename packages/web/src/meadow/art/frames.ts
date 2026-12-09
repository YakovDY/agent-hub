import type { Kit } from "./kit.ts";

/** Main-slime animation ids (AD-86); S1a draws `idle` only, the other eight arrive with S1b. */
export type MainAnim = "idle";

export interface FrameSpec {
  count: number;
  fps: number;
  draw(A: Kit, i: number): void;
}

const w = (i: number, n: number, p = 0): number => Math.sin((i / n + p) * Math.PI * 2);

/**
 * Stand-in animations, variant 1 of `slime-animations-1.html` per state (OQ-E05-2). Idle is
 * "Дихає": slow breathing with an occasional blink.
 */
export const STAND_IN: Record<MainAnim, FrameSpec> = {
  idle: {
    count: 8,
    fps: 5,
    draw: (A, i) => {
      A.slime({ sh: 1 + 0.04 * w(i, 8), sw: 1 - 0.03 * w(i, 8), eye: i === 6 ? "blink" : "open" });
    },
  },
};

export const ANIM_ORDER: readonly MainAnim[] = ["idle"];
