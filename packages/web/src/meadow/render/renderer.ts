import type { BakedAtlas } from "../art/bake.ts";
import type { MainAnim } from "../art/frames.ts";

/** `${shape}|${color}|${size}`; size is `main` here (`sub` arrives with story 2). */
export type AtlasKey = string;

export interface CanvasSize {
  /** CSS px. */
  w: number;
  h: number;
  dpr: number;
}

export interface SlimeDraw {
  /** `s:<sessionId>`. */
  id: string;
  atlas: AtlasKey;
  anim: MainAnim;
  frame: number;
  /** Ground point, art px. */
  x: number;
  y: number;
  z: number;
  /** Height above the ground, art px; always 0 in S1a. */
  lift: number;
  /** Always false in S1a (selection glow is story 2). */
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
