import type { AnimId, BakedAtlas } from "../art/bake.ts";
import { holdsLast, type ShownAnim } from "../model/anim.ts";

/**
 * `${shape}|${color}|${size}` (`main` or `sub`), plus `|sel` for the selected look, plus `|x`
 * for the extra atlas that holds the other variants and `appear`, or `|w` for the wait atlas that holds the waiting takes (a draw names the base key).
 */
export type AtlasKey = string;

export interface CanvasSize {
  /** CSS px. */
  w: number;
  h: number;
  dpr: number;
}

export interface SlimeDraw {
  /** `s:<sessionId>`, `a:<sessionId>:<agentId>` or `d:<sessionId>` (the unseen dot) or `h:<slimeId>` (a lifted slime's shadow). */
  id: string;
  atlas: AtlasKey;
  anim: AnimId;
  /** The variant number of the row, from 1 (`<anim>.<variant>`). */
  variant: number;
  frame: number;
  /** Ground point, art px. */
  x: number;
  y: number;
  z: number;
  /** Sprite scale relative to the field scale: 1 for a main slime, `min(subagentScale, s) / s` for a subagent. */
  size: number;
  /** Whether a click can land on it (false for the dot). */
  hit: boolean;
  /** Height above the ground, art px: a lifted slime's height over its shadow (story 3). */
  lift: number;
  /** Informational: the glow is baked into the `sel` atlas frames (AD-83), never a filter. */
  glow: boolean;
  alpha: number;
}

export interface FieldDraw {
  /** Integer scale: CSS px per art px. */
  scale: number;
  /** Ground texture, art px; `version` changes when it is regenerated. */
  grass: { version: number; width: number; height: number; rgba: Uint8ClampedArray };
}

/** The renderer seam of AD-83: the model sees only this interface, never PixiJS. */
export interface MeadowRenderer {
  mount(canvas: HTMLCanvasElement, size: CanvasSize): Promise<void>;
  setAtlas(key: AtlasKey, atlas: BakedAtlas): void;
  dropAtlas(key: AtlasKey): void;
  /** Called once per animation frame. */
  draw(frame: readonly SlimeDraw[], field: FieldDraw): void;
  /** The slime id under a canvas point (CSS px), top-most first. */
  hit(x: number, y: number): string | null;
  resize(size: CanvasSize): void;
  /**
   * Decoded CPU-side bytes still held next to the GPU copies (FB-46 S2): 0 once every atlas is on
   * the GPU and its source canvas released. Optional; a renderer that keeps none omits it.
   */
  cpuBytes?(): number;
  /**
   * Registers the callback for atlases the GPU lost (a WebGL context restore): the renderer has
   * already dropped them, the engine re-bakes them on demand (the source is not kept, FB-46 S2).
   */
  onAtlasesLost?(callback: (keys: AtlasKey[]) => void): void;
  destroy(): void;
}

/**
 * Where a sprite's top-left corner goes, in art units, so it lands on a whole screen pixel
 * (FB-30): the ground point is rounded in screen px (`art px x scale`), then the cell anchor
 * and lift (art px, scaled by `size`) are taken off in screen px. The sprite art keeps its own
 * pixel grid (it is scaled by the integer field scale); only its position steps one screen pixel.
 */
export function spritePosition(
  draw: Pick<SlimeDraw, "x" | "y" | "size" | "lift">,
  anchor: { ax: number; ay: number },
  scale: number,
): { x: number; y: number } {
  return {
    x: (Math.round(draw.x * scale) - anchor.ax * draw.size * scale) / scale,
    y: (Math.round(draw.y * scale) - (anchor.ay * draw.size + draw.lift) * scale) / scale,
  };
}

/**
 * The frame of a row with `count` frames for a draw frame counted on another row (a variant not
 * baked yet falls back to variant 1): a play-once animation holds the row's last frame, a loop wraps.
 */
export function rowFrame(anim: AnimId, frame: number, count: number): number {
  return holdsLast(anim as ShownAnim) ? Math.min(frame, count - 1) : frame % count;
}
