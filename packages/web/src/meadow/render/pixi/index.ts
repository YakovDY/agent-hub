// The unsafe-eval entry must come first: it replaces PixiJS's `new Function` shader and uniform
// code generators so the renderer runs under the hub's CSP (AD-83, AD-84).
import "pixi.js/unsafe-eval";
import { Application, Container, Rectangle, Sprite, Texture } from "pixi.js";
import { type BakedAtlas, rowId } from "../../art/bake.ts";
import type { BodyStamp } from "../../art/kit.ts";
import { type HitBox, hitTest } from "../../model/hit.ts";
import { releaseCanvas } from "../release-canvas.ts";
import {
  type AtlasKey,
  type CanvasSize,
  type FieldDraw,
  type MeadowRenderer,
  rowFrame,
  type SlimeDraw,
  spritePosition,
} from "../renderer.ts";

/** A frame as it is drawn, and the slime's bodies in it. */
interface FrameEntry {
  texture: Texture;
  bodies: readonly BodyStamp[];
}

interface AtlasEntry {
  /** The atlas's layout only: its pixels live in the texture's canvas, not held twice. */
  atlas: Omit<BakedAtlas, "rgba">;
  texture: Texture;
  frames: Map<string, FrameEntry>;
  /** Bytes of the source canvas still held (0 once the texture is on the GPU and the canvas released). */
  cpuBytes: number;
}

function canvasOf(width: number, height: number, rgba: Uint8ClampedArray): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("2d context unavailable");
  // Copy into a fresh buffer: ImageData wants an ArrayBuffer-backed array.
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  return canvas;
}

/** The PixiJS 8 implementation of the renderer seam (AD-83): plain sprites, no filters. */
/** How long an undrawn sprite is kept hidden before it is destroyed (longer than a dot blink). */
const SPRITE_KEEP_MS = 2000;

export class PixiMeadowRenderer implements MeadowRenderer {
  #app: Application | null = null;
  #world = new Container();
  #grass: Sprite | null = null;
  #grassVersion = -1;
  #grassTexture: Texture | null = null;
  readonly #atlases = new Map<AtlasKey, AtlasEntry>();
  readonly #sprites = new Map<string, Sprite>();
  /** When each undrawn sprite was first missed (ms); kept hidden briefly so a blink reuses it. */
  readonly #missedAt = new Map<string, number>();
  #boxes: HitBox[] = [];
  #scale = 1;
  #canvas: HTMLCanvasElement | null = null;
  #onLost: ((keys: AtlasKey[]) => void) | null = null;
  readonly #restored = (): void => {
    // The GPU lost its textures and the source canvases are released: drop them and let the engine re-bake.
    const keys = [...this.#atlases.keys()];
    for (const key of keys) this.dropAtlas(key);
    if (keys.length > 0) this.#onLost?.(keys);
  };

  async mount(canvas: HTMLCanvasElement, size: CanvasSize): Promise<void> {
    const app = new Application();
    await app.init({
      canvas,
      width: size.w,
      height: size.h,
      resolution: size.dpr,
      autoDensity: true,
      preference: "webgl",
      antialias: false,
      roundPixels: true,
      autoStart: false,
    });
    this.#canvas = canvas;
    canvas.addEventListener("webglcontextrestored", this.#restored);
    app.ticker.stop();
    this.#world.sortableChildren = true;
    app.stage.addChild(this.#world);
    this.#app = app;
  }

  setAtlas(key: AtlasKey, atlas: BakedAtlas): void {
    this.dropAtlas(key);
    const canvas = canvasOf(atlas.width, atlas.height, atlas.rgba);
    const texture = Texture.from(canvas);
    texture.source.scaleMode = "nearest";
    // The canvas is released below, so Pixi must never unload (and re-upload from) an idle atlas;
    // the engine's own eviction drops what nobody uses.
    texture.source.autoGarbageCollect = false;
    // Keep the layout, not the RGBA: the canvas holds the only decoded copy (2 to 3 MB per atlas).
    const { rgba: _pixels, ...layout } = atlas;
    let cpuBytes = canvas.width * canvas.height * 4;
    // FB-46 S2: upload now, then release the canvas so only the GPU copy stays. A lost GPU copy is
    // re-baked by the engine (`onAtlasesLost`), never re-decoded from here.
    const renderer = this.#app?.renderer;
    if (renderer !== undefined && renderer.name === "webgl") {
      renderer.texture.initSource(texture.source);
      cpuBytes -= releaseCanvas(canvas);
    }
    this.#atlases.set(key, { atlas: layout, texture, frames: new Map(), cpuBytes });
  }

  cpuBytes(): number {
    let bytes = 0;
    for (const entry of this.#atlases.values()) bytes += entry.cpuBytes;
    return bytes;
  }

  onAtlasesLost(callback: (keys: AtlasKey[]) => void): void {
    this.#onLost = callback;
  }

  dropAtlas(key: AtlasKey): void {
    const entry = this.#atlases.get(key);
    if (entry === undefined) return;
    for (const sprite of this.#sprites.values()) {
      if (sprite.label === key) sprite.visible = false;
    }
    for (const frame of entry.frames.values()) frame.texture.destroy(false);
    entry.texture.destroy(true);
    this.#atlases.delete(key);
  }

  /**
   * The frame texture of a draw and the slime's body in it: its `<anim>.<variant>` row in the base atlas, or in the extra
   * atlas (`<key>|x`) or the wait atlas (`<key>|w`) when the row lives there; a variant not baked yet shows variant 1 of
   * the base atlas, at the same moment of its loop (technical decision 2). Null when no row has it.
   */
  #frameOf(base: AtlasEntry, draw: SlimeDraw): FrameEntry | null {
    const want = rowId(draw.anim, draw.variant);
    let entry = base;
    let id = want;
    let row = base.atlas.anims[want];
    if (row === undefined) {
      const extra = this.#atlases.get(`${draw.atlas}|x`);
      row = extra?.atlas.anims[want];
      if (row !== undefined && extra !== undefined) entry = extra;
    }
    if (row === undefined) {
      const wait = this.#atlases.get(`${draw.atlas}|w`);
      row = wait?.atlas.anims[want];
      if (row !== undefined && wait !== undefined) entry = wait;
    }
    if (row === undefined) {
      id = rowId(draw.anim, 1);
      row = base.atlas.anims[id];
    }
    if (row === undefined) return null;
    const frame = rowFrame(draw.anim, draw.frame, row.count);
    const cacheKey = `${id}|${frame}`;
    const cached = entry.frames.get(cacheKey);
    if (cached) return cached;
    const cell = row.cells[frame];
    if (!cell) return null;
    const { w, h } = entry.atlas.cell;
    const texture = new Texture({
      source: entry.texture.source,
      frame: new Rectangle(cell[0], cell[1], w, h),
    });
    const bodies = row.bodies[frame] ?? [];
    // A frame that draws no slime (a puddle, a puff) is touched where the slime rests.
    const made = { texture, bodies: bodies.length > 0 ? bodies : [entry.atlas.rest] };
    entry.frames.set(cacheKey, made);
    return made;
  }

  draw(frame: readonly SlimeDraw[], field: FieldDraw): void {
    const app = this.#app;
    if (app === null) return;
    this.#scale = field.scale;
    if (this.#grassVersion !== field.grass.version) {
      this.#grassTexture?.destroy(true);
      this.#grassTexture = Texture.from(
        canvasOf(field.grass.width, field.grass.height, field.grass.rgba),
      );
      this.#grassTexture.source.scaleMode = "nearest";
      if (this.#grass === null) {
        this.#grass = new Sprite(this.#grassTexture);
        app.stage.addChildAt(this.#grass, 0);
      } else this.#grass.texture = this.#grassTexture;
      this.#grassVersion = field.grass.version;
    }
    this.#grass?.scale.set(field.scale);
    this.#world.scale.set(field.scale);

    const seen = new Set<string>();
    const boxes: HitBox[] = [];
    for (const draw of frame) {
      const entry = this.#atlases.get(draw.atlas);
      if (entry === undefined) continue;
      const shown = this.#frameOf(entry, draw);
      if (shown === null) continue;
      const { texture, bodies } = shown;
      let sprite = this.#sprites.get(draw.id);
      if (sprite === undefined) {
        sprite = new Sprite(texture);
        this.#sprites.set(draw.id, sprite);
        this.#world.addChild(sprite);
      }
      sprite.label = draw.atlas;
      sprite.texture = texture;
      sprite.visible = true;
      const { ax, ay } = entry.atlas.cell;
      const { x, y } = spritePosition(draw, { ax, ay }, field.scale);
      sprite.scale.set(draw.size);
      sprite.position.set(x, y);
      sprite.zIndex = draw.z;
      sprite.alpha = draw.alpha;
      seen.add(draw.id);
      // A slime is touched on the body of the frame shown (not the dot, nor what flies around it).
      if (draw.hit) {
        boxes.push({
          id: draw.id,
          x,
          y,
          w: entry.atlas.cell.w * draw.size,
          h: entry.atlas.cell.h * draw.size,
          z: draw.z,
          size: draw.size,
          bodies,
        });
      }
    }
    // Mark and sweep: a sprite not drawn this frame is hidden, and destroyed only after
    // SPRITE_KEEP_MS undrawn, so a blinking dot does not recreate its sprite every blink.
    const at = performance.now();
    for (const [id, sprite] of this.#sprites) {
      if (seen.has(id)) {
        this.#missedAt.delete(id);
        continue;
      }
      sprite.visible = false;
      const missed = this.#missedAt.get(id);
      if (missed === undefined) {
        this.#missedAt.set(id, at);
        continue;
      }
      if (at - missed < SPRITE_KEEP_MS) continue;
      this.#world.removeChild(sprite);
      sprite.destroy();
      this.#sprites.delete(id);
      this.#missedAt.delete(id);
    }
    this.#boxes = boxes;
    app.renderer.render({ container: app.stage });
  }

  hit(x: number, y: number): string | null {
    return hitTest(this.#boxes, x / this.#scale, y / this.#scale);
  }

  resize(size: CanvasSize): void {
    this.#app?.renderer.resize(size.w, size.h, size.dpr);
  }

  destroy(): void {
    this.#canvas?.removeEventListener("webglcontextrestored", this.#restored);
    this.#canvas = null;
    this.#onLost = null;
    for (const key of [...this.#atlases.keys()]) this.dropAtlas(key);
    this.#sprites.clear();
    this.#grassTexture?.destroy(true);
    this.#app?.destroy(false, { children: true });
    this.#app = null;
  }
}

/** Factory the lazy import resolves to. */
export function createPixiRenderer(): MeadowRenderer {
  return new PixiMeadowRenderer();
}
