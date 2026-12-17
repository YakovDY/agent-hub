/**
 * FB-62: inline images for a user message. The core names image files by path; the host reads
 * them itself (same user, so megabytes never cross the host socket), re-checks that each lies
 * under one of its readable folders, sniffs the magic bytes and sends the sniffed media type.
 * A file that fails any check is left out: the message text names its path anyway.
 */
import { constants } from "node:fs";
import { realpath } from "node:fs/promises";
import { sep } from "node:path";
import { HOST_IMAGE_MAX_BYTES } from "@agent-hub/contract/host";
import { fileGuard } from "@agent-hub/platform/fs";

export type ImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export interface ImageBlock {
  type: "image";
  source: { type: "base64"; media_type: ImageMediaType; data: string };
}

/** The media type the leading bytes show, or null (HEIC and anything else go by path only). */
export function sniffImage(head: Buffer): ImageMediaType | null {
  if (
    head.length >= 8 &&
    head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "image/png";
  }
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return "image/jpeg";
  }
  if (head.length >= 6 && /^GIF8[79]a$/.test(head.subarray(0, 6).toString("latin1"))) {
    return "image/gif";
  }
  if (
    head.length >= 12 &&
    head.subarray(0, 4).toString("latin1") === "RIFF" &&
    head.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function under(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/**
 * One image block, or null when the file is outside `dirs`, is not a regular file, is over
 * `HOST_IMAGE_MAX_BYTES`, is not a PNG/JPEG/GIF/WebP by its magic bytes or cannot be read.
 */
export async function readImageBlock(
  path: string,
  dirs: readonly string[],
): Promise<ImageBlock | null> {
  try {
    const real = await realpath(path);
    let inside = false;
    for (const dir of dirs) {
      if (under(real, await realpath(dir).catch(() => dir))) inside = true;
    }
    if (!inside) return null;
    const handle = await fileGuard.openConfined(real, constants.O_RDONLY);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > HOST_IMAGE_MAX_BYTES || info.size === 0) return null;
      // Best effort against a swap between the check and the open: the path must still resolve
      // to the same place (a symlink in the chain would now point elsewhere).
      if ((await realpath(path)) !== real) return null;
      // Read at most the size seen; a file that grew past the cap meanwhile is refused.
      const bytes = Buffer.alloc(info.size);
      const { bytesRead } = await handle.read(bytes, 0, info.size, 0);
      const extra = await handle.read(Buffer.alloc(1), 0, 1, info.size);
      if (bytesRead !== info.size || extra.bytesRead > 0) return null;
      const mediaType = sniffImage(bytes.subarray(0, 16));
      if (mediaType === null) return null;
      return {
        type: "image",
        source: { type: "base64", media_type: mediaType, data: bytes.toString("base64") },
      };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
