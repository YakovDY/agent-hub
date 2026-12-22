/**
 * FB-62 S4: the composer's attachment strip as pure state. Each file the user adds becomes an
 * item that goes uploading -> done (it holds the core's upload id) or failed (it holds the
 * text to show); the reducer and the limit checks here carry no DOM and no network.
 */
import { UPLOAD_LIMITS } from "@agent-hub/contract";
import { ApiError, NetworkError } from "../api/client.ts";
import { t } from "../i18n/uk.ts";
import { farFileText } from "./file-failure.ts";

/** `expired`: a file restored from a draft that the core no longer holds (FB-79). */
export type AttachmentStatus = "uploading" | "done" | "failed" | "expired";

export interface AttachmentItem {
  /** Local key; the upload id exists only once the core accepted the bytes. */
  localId: string;
  name: string;
  bytes: number;
  /** The browser's advisory type; images get a `blob:` preview. */
  mime: string;
  status: AttachmentStatus;
  /** Bytes sent so far (uploading). */
  loaded: number;
  uploadId?: string;
  /** The core's upload kind, known once it accepted the bytes (kept in the draft). */
  kind?: string;
  /** Restored from a draft and not yet confirmed to still exist on the core (FB-79). */
  unverified?: boolean;
  error?: string;
  /** A `blob:` URL of the local image; the controller revokes it. */
  previewUrl?: string;
}

export type AttachmentAction =
  | { type: "add"; items: AttachmentItem[] }
  | { type: "progress"; localId: string; loaded: number }
  | { type: "done"; localId: string; uploadId: string; kind?: string }
  | { type: "verified"; localId: string; previewUrl?: string }
  | { type: "expire"; localIds: readonly string[] }
  | { type: "fail"; localId: string; error: string }
  | { type: "remove"; localId: string }
  | { type: "clear" };

export function attachmentsReducer(
  state: readonly AttachmentItem[],
  action: AttachmentAction,
): readonly AttachmentItem[] {
  const patch = (localId: string, change: Partial<AttachmentItem>) =>
    state.map((item) => (item.localId === localId ? { ...item, ...change } : item));
  switch (action.type) {
    case "add":
      return [...state, ...action.items];
    case "progress":
      return state.some((i) => i.localId === action.localId && i.status === "uploading")
        ? patch(action.localId, { loaded: action.loaded })
        : state;
    case "done":
      return state.some((i) => i.localId === action.localId && i.status === "uploading")
        ? state.map((i) =>
            i.localId === action.localId
              ? {
                  ...i,
                  status: "done" as const,
                  uploadId: action.uploadId,
                  loaded: i.bytes,
                  ...(action.kind === undefined ? {} : { kind: action.kind }),
                }
              : i,
          )
        : state;
    case "verified":
      return state.map((i) => {
        if (i.localId !== action.localId || i.status !== "done") return i;
        const { unverified: _unverified, ...rest } = i;
        return action.previewUrl === undefined ? rest : { ...rest, previewUrl: action.previewUrl };
      });
    case "expire": {
      const ids = new Set(action.localIds);
      if (!state.some((i) => ids.has(i.localId) && i.status === "done")) return state;
      return state.map((i) =>
        ids.has(i.localId) && i.status === "done"
          ? { ...i, status: "expired" as const, error: t("attach.expired") }
          : i,
      );
    }
    case "fail":
      return state.some((i) => i.localId === action.localId && i.status === "uploading")
        ? patch(action.localId, { status: "failed", error: action.error })
        : state;
    case "remove":
      return state.filter((i) => i.localId !== action.localId);
    case "clear":
      return [];
  }
}

/** Upload progress in whole percent (0 to 100); a finished item is 100. */
export function progressPercent(item: AttachmentItem): number {
  if (item.status === "done") return 100;
  if (item.bytes <= 0) return 0;
  return Math.min(100, Math.round((item.loaded / item.bytes) * 100));
}

const MIB = 1024 * 1024;

/** A limit in MB for a message ("200 МБ"). */
function limitText(bytes: number): string {
  return `${Math.round(bytes / MIB)} МБ`;
}

export function isVideoType(mime: string): boolean {
  return mime.toLowerCase().startsWith("video/");
}

export function isImageType(mime: string): boolean {
  return mime.toLowerCase().startsWith("image/");
}

/** The per-file cap the browser can know (the core sniffs the real kind and re-checks). */
export function perFileLimit(mime: string): number {
  return isVideoType(mime) ? UPLOAD_LIMITS.videoBytes : UPLOAD_LIMITS.fileBytes;
}

export interface FileLike {
  name: string;
  size: number;
  type: string;
}

/**
 * Checks `files` in order against the contract limits, counting what the strip already holds
 * (failed items do not count). Returns one entry per file: null when it may upload, else the
 * Ukrainian refusal.
 */
export function checkFiles(
  existing: readonly AttachmentItem[],
  files: readonly FileLike[],
): (string | null)[] {
  const held = existing.filter((i) => i.status !== "failed" && i.status !== "expired");
  let count = held.length;
  let bytes = held.reduce((sum, i) => sum + i.bytes, 0);
  return files.map((file) => {
    const limit = perFileLimit(file.type);
    if (file.size > limit) {
      return isVideoType(file.type)
        ? t("attach.tooBigVideo", { name: file.name, limit: limitText(limit) })
        : t("attach.tooBig", { name: file.name, limit: limitText(limit) });
    }
    if (count >= UPLOAD_LIMITS.perMessageFiles) {
      return t("attach.tooMany", { limit: UPLOAD_LIMITS.perMessageFiles });
    }
    if (bytes + file.size > UPLOAD_LIMITS.perMessageBytes) {
      return t("attach.tooBigTotal", { limit: limitText(UPLOAD_LIMITS.perMessageBytes) });
    }
    count += 1;
    bytes += file.size;
    return null;
  });
}

/** What a failed upload means to the user; `machine`: the name of the computer it was for. */
export function uploadFailureText(error: unknown, machine: string | null = null): string {
  const far = machine === null ? null : farFileText(error, machine);
  if (far !== null) return far;
  if (error instanceof ApiError) {
    switch (error.code) {
      case "upload_too_large":
        return t("attach.err.tooLarge");
      case "upload_quota":
        return t("attach.err.quota");
      case "rate_limited":
        return t("attach.err.busy");
      case "length_required":
      case "bad_request":
        return t("attach.err.rejected", { code: error.code });
      default:
        return t("errors.withCode", { text: t("errors.coreRefused"), code: error.code });
    }
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

/** The send cannot go yet: a file failed or was lost. Its message is shown as is. */
export class AttachmentsFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttachmentsFailed";
  }
}

/** Files of a clipboard paste worth taking: a text paste with an image alongside stays text. */
export function pastedFiles(files: readonly File[], text: string): File[] {
  if (files.length === 0) return [];
  return text === "" || files.some((f) => !isImageType(f.type)) ? [...files] : [];
}

/** A drag carries files (not selected text or a link). */
export function dragHasFiles(types: readonly string[] | null | undefined): boolean {
  return types?.includes("Files") ?? false;
}
