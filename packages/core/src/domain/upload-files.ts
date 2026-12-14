/**
 * FB-62 file rules, pure: the safe name a stored file gets (D3) and magic-byte sniffing (D7).
 * The core trusts the first bytes, never the browser's type or the extension.
 */
import type { UploadKind } from "@agent-hub/contract";

/** Bytes of the head the sniffer reads. */
export const SNIFF_BYTES = 4096;

export interface Sniffed {
  kind: UploadKind;
  /** Bare media type. */
  mime: string;
  /** Extensions (lower case, no dot) that agree with the bytes; the first is the canonical one. */
  extensions: readonly string[];
}

const OTHER: Sniffed = { kind: "other", mime: "application/octet-stream", extensions: [] };
const TEXT: Sniffed = { kind: "text", mime: "text/plain", extensions: [] };

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"]);
const HEIF_BRANDS = new Set(["mif1", "msf1"]);

function startsWith(head: Uint8Array, bytes: readonly number[], at = 0): boolean {
  return bytes.every((byte, index) => head[at + index] === byte);
}

function ascii(head: Uint8Array, from: number, to: number): string {
  return Buffer.from(head.subarray(from, to)).toString("latin1");
}

/** Valid UTF-8 with no NUL in the head; a multi-byte sequence cut by the head's end is fine. */
function isText(head: Uint8Array, truncated: boolean): boolean {
  if (head.length === 0 || head.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: truncated });
    return true;
  } catch {
    return false;
  }
}

/** Decides kind and type from the first bytes (`head` = up to `SNIFF_BYTES`, `truncated` = more follow). */
export function sniff(head: Uint8Array, truncated: boolean): Sniffed {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: "image", mime: "image/png", extensions: ["png"] };
  }
  if (startsWith(head, [0xff, 0xd8, 0xff])) {
    return { kind: "image", mime: "image/jpeg", extensions: ["jpg", "jpeg", "jpe", "jfif"] };
  }
  if (ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a") {
    return { kind: "image", mime: "image/gif", extensions: ["gif"] };
  }
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") {
    return { kind: "image", mime: "image/webp", extensions: ["webp"] };
  }
  if (ascii(head, 0, 5) === "%PDF-") {
    return { kind: "pdf", mime: "application/pdf", extensions: ["pdf"] };
  }
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) {
    return { kind: "video", mime: "video/webm", extensions: ["webm", "mkv"] };
  }
  if (ascii(head, 4, 8) === "ftyp") {
    const brand = ascii(head, 8, 12).trim().toLowerCase();
    if (HEIC_BRANDS.has(brand)) {
      return { kind: "image", mime: "image/heic", extensions: ["heic", "heif"] };
    }
    if (HEIF_BRANDS.has(brand)) {
      return { kind: "image", mime: "image/heif", extensions: ["heif", "heic"] };
    }
    if (brand === "avif" || brand === "avis") {
      return { kind: "image", mime: "image/avif", extensions: ["avif"] };
    }
    if (brand === "qt") {
      return { kind: "video", mime: "video/quicktime", extensions: ["mov", "qt"] };
    }
    return { kind: "video", mime: "video/mp4", extensions: ["mp4", "m4v", "mov", "3gp"] };
  }
  return isText(head, truncated) ? TEXT : OTHER;
}

const BIDI_AND_FORMAT = /[\p{Cc}\p{Cf}]/gu;
const DISALLOWED = /[^\p{L}\p{N} ._()+-]/gu;
/** The longest extension that is kept apart from the stem when shortening. */
const MAX_EXTENSION_BYTES = 16;

function utf8Length(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function truncateBytes(text: string, max: number): string {
  let out = "";
  let used = 0;
  for (const char of text) {
    const size = utf8Length(char);
    if (used + size > max) break;
    out += char;
    used += size;
  }
  return out;
}

/** Splits `name` into stem and extension (with its dot); no stem or a long tail means no extension. */
function splitExtension(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { stem: name, ext: "" };
  const ext = name.slice(dot);
  if (utf8Length(ext) > MAX_EXTENSION_BYTES) return { stem: name, ext: "" };
  return { stem: name.slice(0, dot), ext };
}

/**
 * The name a stored file gets: basename only (anything up to the last `/` or `\` goes), NFC,
 * control, format and bidi characters dropped, anything outside letters, digits, space and
 * `._()+-` replaced by `_`, no leading dot, at most `maxBytes` UTF-8 bytes with the extension
 * kept, empty becomes `file`. When the sniffed type has known extensions and the name's does
 * not match, the canonical extension replaces it (`photo.heic` sniffed as JPEG is `photo.jpg`).
 */
export function safeName(raw: string, sniffed: Sniffed | null = null, maxBytes = 100): string {
  const base = raw.split(/[/\\]/).at(-1) ?? "";
  let name = base.normalize("NFC").replace(BIDI_AND_FORMAT, "").replace(DISALLOWED, "_");
  name = name.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  let { stem, ext } = splitExtension(name);
  if (sniffed && sniffed.extensions.length > 0) {
    const current = ext.slice(1).toLowerCase();
    if (!sniffed.extensions.includes(current)) {
      ext = `.${sniffed.extensions[0]}`;
    }
  }
  const room = Math.max(1, maxBytes - utf8Length(ext));
  stem = truncateBytes(stem, room).replace(/[.\s]+$/, "");
  if (stem === "") stem = "file";
  return `${stem}${ext}`;
}
