import type { AnimId, BakedAtlas } from "../art/bake.ts";

/** `${shape}|${color}|${size}` (`main` or `sub`), plus `|sel` for the selected look. */
export type AtlasKey = string;

export interface CanvasSize {
  /** CSS px. */
  w: number;
  h: number;
  dpr: number;
}

export interface SlimeDraw {
  /** `s:<sessionId>`, `a:<sessionId>:<agentId>` or `d:<sessionId>` (the unseen dot). */
  id: string;
  atlas: AtlasKey;
  anim: AnimId;
  frame: number;
  /** Ground point, art px. */
  x: number;
  y: number;
  z: number;
  /** Sprite scale relative to the field scale: 1 for a main slime, `min(subagentScale, s) / s` for a subagent. */
  size: number;
  /** Whether a click can land on it (false for the dot). */
  hit: boolean;
  /** Height above the ground, art px; always 0 until story 3. */
  lift: number;
  /** Informational: the glow is baked into the `sel` atlas frames (AD-83), never a filter. */
  glow: boolean;
  /** Always null in S1a (the shadow rule is story 3). */
  shadow: { x: number; y: number } | null;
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
  destroy(): void;
}
