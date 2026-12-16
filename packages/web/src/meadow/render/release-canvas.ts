/**
 * Frees a canvas's backing store (FB-46 S2): a 0x0 canvas keeps no pixels. Returns the bytes freed.
 * Only safe once the texture is on the GPU and the renderer never re-uploads from it.
 */
export function releaseCanvas(canvas: { width: number; height: number }): number {
  const bytes = canvas.width * canvas.height * 4;
  canvas.width = 0;
  canvas.height = 0;
  return bytes;
}
