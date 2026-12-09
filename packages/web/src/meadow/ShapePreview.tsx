import { SLIME_SHAPES, type SlimeShape } from "@agent-hub/contract";
import { useEffect, useRef } from "react";
import { sprite } from "./art/sprite.ts";

/** Half-width of the main slime in art px (the meadow's `MAIN_R`). */
const PREVIEW_R = 9;
/** CSS px per art px of the preview. */
const SCALE = 2;

/**
 * A pixel preview of one shape in a project's colour at the current body translucency, drawn by
 * the meadow's own art code (`art/sprite`), so the picker shows what the meadow will draw
 * (AD-93, AD-97). Loaded lazily by Settings; it imports only `art/`, never `render/` or PixiJS.
 */
export default function ShapePreview({
  shape,
  color,
  translucency,
}: {
  shape: SlimeShape;
  color: string;
  translucency: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const index = Math.max(0, SLIME_SHAPES.indexOf(shape));
  const art = sprite(index, PREVIEW_R, {}, color, translucency);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const pixels = new Uint8ClampedArray(art.data);
    ctx.clearRect(0, 0, art.width, art.height);
    ctx.putImageData(new ImageData(pixels, art.width, art.height), 0, 0);
  }, [art]);
  return (
    <span aria-hidden="true">
      <canvas
        ref={canvas}
        className="shape-preview"
        width={art.width}
        height={art.height}
        style={{ width: art.width * SCALE, height: art.height * SCALE }}
      />
    </span>
  );
}
