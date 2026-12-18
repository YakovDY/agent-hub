/**
 * FB-62 S3: reads the `<hub-attachments>` block the core appended to a message it sent
 * (`domain/attachments.ts`, plan D4/D6) back into `ConversationItem.attachments` and strips the
 * block from the shown text. Only a hub-origin top-level `user_text` is read (the origin comes
 * from the AD-46 ledger), so a block typed by the user or quoted by the agent stays plain text.
 * Pure: the upload rows come in through `UploadLookup`.
 */
import type { ConversationAttachment, ConversationItem, UploadKind } from "@agent-hub/contract";
import { createPaths } from "@agent-hub/platform/paths";

/** What the core knows of one upload (null: no row, or a row of another session). */
export interface UploadInfo {
  kind: UploadKind;
  bytes: number;
  /** Epoch ms. */
  expiresAt: number;
  /** The row says it was deleted, or the file is gone. */
  gone: boolean;
}
export type UploadLookup = (uploadId: string) => UploadInfo | null;

export interface AttachmentOptions {
  /** The session the messages belong to: a path under another session's folder is ignored. */
  sessionId?: string;
  uploads?: UploadLookup;
  /** The uploads root: an entry under `<root>/<sessionId>/` with no row is a purged file. */
  root?: string;
  /** Epoch ms, for `expired`. */
  now?: () => number;
  /** Injectable for tests; default `process.platform`. */
  platform?: string;
}

const OPEN = '<hub-attachments expires="';
const CLOSE = "</hub-attachments>";
const LINE =
  /^- (\/.+)\/([0-9a-f-]{36})\/([0-9A-HJKMNP-TV-Z]{26})-(.+) \(([^(),]+), (\d+(?:\.\d)? (?:B|KB|MB|GB))\)$/;
/** win32: a drive path and either separator (the hub on Windows writes its own native paths). */
const LINE_WIN32 =
  /^- ((?:\/|[A-Za-z]:[\\/]).+)[\\/]([0-9a-f-]{36})[\\/]([0-9A-HJKMNP-TV-Z]{26})-(.+) \(([^(),]+), (\d+(?:\.\d)? (?:B|KB|MB|GB))\)$/;
const UNITS: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 };

function kindOfMime(mime: string): UploadKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("text/")) return "text";
  return "other";
}

function bytesOf(size: string): number {
  const [value, unit] = size.split(" ");
  return Math.round(Number(value) * (UNITS[unit ?? "B"] ?? 1));
}

function sameDir(a: string | undefined, b: string, win: boolean): boolean {
  if (a === undefined) return false;
  return win ? createPaths({ platform: "win32" }).samePath(a, b) : a === b;
}

export interface ParsedBlock {
  /** The user's text without the block. */
  text: string;
  attachments: ConversationAttachment[];
}

/** Parses the trailing block of a hub-sent text; null when there is none or it is malformed. */
export function parseAttachmentBlock(
  text: string,
  options: AttachmentOptions = {},
): ParsedBlock | null {
  const start = text.lastIndexOf(OPEN);
  if (start < 0) return null;
  const trimmed = text.trimEnd();
  if (!trimmed.endsWith(CLOSE)) return null;
  const head = text.slice(start + OPEN.length);
  const quote = head.indexOf('">\n');
  if (quote < 0) return null;
  const expiresMs = Date.parse(head.slice(0, quote));
  const inner = head.slice(quote + 3, trimmed.length - start - OPEN.length - CLOSE.length);
  const now = options.now?.() ?? Date.now();
  const attachments: ConversationAttachment[] = [];
  const win = (options.platform ?? process.platform) === "win32";
  for (const line of inner.split("\n")) {
    const m = (win ? LINE_WIN32 : LINE).exec(line);
    if (!m) continue;
    const [, dirOf, sessionDir, ulid, name, mime, size] = m;
    if (options.sessionId !== undefined && sessionDir !== options.sessionId) continue;
    const uploadId = `upl_${ulid}`;
    const info = options.uploads?.(uploadId) ?? null;
    const known = options.uploads !== undefined;
    // A hand-written block in a hub-sent text names no upload row of this session: plain text.
    const purged =
      known && info === null && options.root !== undefined && sameDir(dirOf, options.root, win);
    if (known && info === null && !purged) return null;
    const kind = info?.kind ?? kindOfMime(mime ?? "");
    const expiresAtMs = info?.expiresAt ?? expiresMs;
    if (!Number.isFinite(expiresAtMs)) continue;
    const expired = purged || (info?.gone ?? false) || expiresAtMs <= now;
    attachments.push({
      uploadId,
      name: name ?? "file",
      kind,
      bytes: info?.bytes ?? bytesOf(size ?? "0 B"),
      expiresAt: new Date(expiresAtMs).toISOString(),
      expired,
      preview: kind === "image" && !expired,
    });
  }
  if (attachments.length === 0) return null;
  return { text: text.slice(0, start).replace(/\n{1,2}$/, ""), attachments };
}

/**
 * Applies the block to the items of one message: hub-origin `user_text` items gain
 * `attachments` and lose the block; the message's `[image]` items (the inline copies the host
 * sent) fold into the same chips.
 */
export function foldAttachments(
  items: ConversationItem[],
  options: AttachmentOptions,
): ConversationItem[] {
  let folded = false;
  const mapped = items.map((item) => {
    if (item.kind !== "user_text" || item.origin !== "hub" || typeof item.text !== "string") {
      return item;
    }
    const parsed = parseAttachmentBlock(item.text, options);
    if (!parsed) return item;
    folded = true;
    return { ...item, text: parsed.text, attachments: parsed.attachments };
  });
  if (!folded) return items;
  return mapped.filter((item) => !(item.kind === "user_text" && item.text === "[image]"));
}
