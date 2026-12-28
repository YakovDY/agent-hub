/**
 * FB-62, FB-94: what Claude is told of a message's files: the `<hub-attachments>` block after the
 * user's own text, with the absolute paths the hub gave, and the images the SDK host may also show
 * the model. The composed text is what the transcript holds and what the hub hashes.
 */
import { INLINE_IMAGE_MAX_BYTES, UPLOAD_LIMITS } from "@agent-hub/contract";
import type { DeliveredAttachment } from "@agent-hub/contract/provider/v2";

/** Media types of an image the SDK host may send inline (HEIC and others go by path only). */
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** The hub's default life of an upload, for a core that does not say. */
export const UPLOAD_TTL_HOURS: number = UPLOAD_LIMITS.ttlHours;

/** `412 KB`, `38 MB`: one decimal below 10, none above. */
export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = unit === 0 || value >= 10 ? String(Math.round(value)) : value.toFixed(1);
  return `${text} ${units[unit]}`;
}

/**
 * The text the agent receives: the user's own text, then the block (D4). `expires` is the
 * earliest expiry among the files. No files: the text as it is.
 */
export function composeMessageText(
  text: string,
  files: readonly DeliveredAttachment[],
  ttlHours: number,
): string {
  if (files.length === 0) return text;
  const expires = new Date(Math.min(...files.map((file) => Date.parse(file.expiresAt))))
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  const video = files.some((file) => file.kind === "video");
  const lines = files.map((file) => `- ${file.path} (${file.mime}, ${formatBytes(file.bytes)})`);
  const intro =
    `The user attached these files through agent-hub. They are temporary: the hub deletes them ` +
    `${ttlHours} hours after upload (at the time above). Copy anything you need to keep into a ` +
    `folder of your own (for example inside the project) before then.` +
    (video
      ? " You cannot view videos directly; extract frames (for example with ffmpeg) if you need to see them."
      : "");
  const block = `<hub-attachments expires="${expires}">\n${intro}\n${lines.join("\n")}\n</hub-attachments>`;
  return text.length > 0 ? `${text}\n\n${block}` : block;
}

export function inlineImages(
  files: readonly DeliveredAttachment[],
): Array<{ path: string; mediaType: string }> {
  return files
    .filter((file) => file.kind === "image" && INLINE_IMAGE_TYPES.has(file.mime))
    .filter((file) => file.bytes <= INLINE_IMAGE_MAX_BYTES)
    .map((file) => ({ path: file.path, mediaType: file.mime }));
}
