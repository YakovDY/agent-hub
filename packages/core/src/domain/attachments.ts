/**
 * FB-62 S2: what a message with uploads becomes (plan D4). The client sends upload ids; the core
 * checks and binds them (AD-20), composes the `<hub-attachments>` block with the absolute paths
 * itself (a client never supplies a path) and lists the images the SDK host may also show the
 * model. The composed text is what the answer ledger hashes (AD-46). Logs carry counts only.
 */
import { stat } from "node:fs/promises";
import { ErrorCodes, INLINE_IMAGE_MAX_BYTES } from "@agent-hub/contract";
import type { UploadRow } from "../store/uploads.ts";
import { UploadError, type UploadErrorCode, type UploadService } from "./uploads.ts";

/** Status, closed-list code and message of an upload refusal (routes and commands share it). */
const REFUSALS: Record<UploadErrorCode, { status: number; code: string; message: string }> = {
  bad_request: { status: 400, code: ErrorCodes.badRequest, message: "Invalid upload." },
  session_not_found: { status: 404, code: ErrorCodes.sessionNotFound, message: "Unknown session." },
  length_required: {
    status: 411,
    code: ErrorCodes.lengthRequired,
    message: "The upload needs a Content-Length.",
  },
  upload_too_large: {
    status: 413,
    code: ErrorCodes.uploadTooLarge,
    message: "The file is larger than the hub accepts.",
  },
  upload_quota: {
    status: 507,
    code: ErrorCodes.uploadQuota,
    message: "The hub has no room for this file.",
  },
  upload_not_found: { status: 404, code: ErrorCodes.uploadNotFound, message: "Unknown upload." },
  upload_expired: {
    status: 409,
    code: ErrorCodes.uploadExpired,
    message: "The upload has expired.",
  },
  upload_bound_elsewhere: {
    status: 409,
    code: ErrorCodes.uploadBoundElsewhere,
    message: "The upload belongs to another session.",
  },
  upload_sent: {
    status: 409,
    code: ErrorCodes.uploadSent,
    message: "The upload was already sent.",
  },
  too_many_in_flight: {
    status: 429,
    code: ErrorCodes.rateLimited,
    message: "Too many uploads at once; try again later.",
  },
  unsafe_folder: { status: 500, code: ErrorCodes.internal, message: "Internal error." },
  idle_timeout: { status: 408, code: ErrorCodes.badRequest, message: "The upload stalled." },
};

export function uploadRefusal(error: UploadError): {
  status: number;
  code: string;
  message: string;
} {
  return REFUSALS[error.code];
}

/** Media types of an image the SDK host may send inline (HEIC and others go by path only). */
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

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
 * earliest expiry among the files.
 */
export function composeMessageText(
  text: string,
  files: ReadonlyArray<{ path: string; row: UploadRow }>,
  ttlHours: number,
): string {
  const expires = new Date(Math.min(...files.map(({ row }) => row.expiresAt)))
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  const video = files.some(({ row }) => row.kind === "video");
  const lines = files.map(({ path, row }) => `- ${path} (${row.mime}, ${formatBytes(row.bytes)})`);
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

/** A message's uploads, checked, bound and composed. */
export interface PreparedAttachments {
  rows: UploadRow[];
  /** The text to send and hash. */
  text: string;
  /** Images the SDK host may show the model (path-only elsewhere). */
  images: Array<{ path: string; mediaType: string }>;
  /** The session's uploads folder. */
  dir: string;
}

export class AttachmentDelivery {
  private readonly uploads: UploadService;

  constructor(uploads: UploadService) {
    this.uploads = uploads;
  }

  /**
   * The read-only checks of a message's uploads (known, not deleted, not expired, not sent, not
   * bound elsewhere, file there, per-message caps). Throws `UploadError`; changes nothing.
   */
  async precheck(sessionId: string, ids: readonly string[]): Promise<UploadRow[]> {
    const rows: UploadRow[] = [];
    for (const id of [...new Set(ids)]) {
      const row = this.uploads.get(id);
      if (!row || row.deletedAt !== null) throw new UploadError("upload_not_found");
      if (this.uploads.isExpired(row)) throw new UploadError("upload_expired");
      if (row.sentAt !== null) throw new UploadError("upload_sent");
      if (row.sessionId !== null && row.sessionId !== sessionId) {
        throw new UploadError("upload_bound_elsewhere");
      }
      try {
        await stat(this.uploads.pathOf(row));
      } catch {
        throw new UploadError("upload_expired");
      }
      rows.push(row);
    }
    this.uploads.checkMessage(rows);
    return rows;
  }

  /**
   * Checks every id (`precheck`), reserves them for this one message (a concurrent use is
   * `upload_sent`), binds them to `sessionId` (a staged one moves into its folder) and composes
   * the text. Throws `UploadError`; on any failure the uploads it bound go back to `staged/`
   * and the reservation is released, so nothing is left half done. Call `finish` when the
   * message is settled.
   */
  async prepare(
    sessionId: string,
    ids: readonly string[],
    text: string,
  ): Promise<PreparedAttachments> {
    const unique = [...new Set(ids)];
    this.uploads.reserve(unique);
    const newlyBound: string[] = [];
    try {
      const rows = await this.precheck(sessionId, unique);
      const bound: UploadRow[] = [];
      for (const row of rows) {
        bound.push(await this.uploads.bind(row.id, sessionId));
        if (row.sessionId === null) newlyBound.push(row.id);
      }
      const files = bound.map((row) => ({ path: this.uploads.pathOf(row), row }));
      const images = files
        .filter(({ row }) => row.kind === "image" && INLINE_IMAGE_TYPES.has(row.mime))
        .filter(({ row }) => row.bytes <= INLINE_IMAGE_MAX_BYTES)
        .map(({ path, row }) => ({ path, mediaType: row.mime }));
      return {
        rows: bound,
        text: composeMessageText(text, files, this.uploads.ttlHours),
        images,
        dir: this.uploads.sessionDir(sessionId),
      };
    } catch (error) {
      for (const id of newlyBound) await this.uploads.unbind(id, sessionId).catch(() => undefined);
      this.uploads.unreserve(unique);
      throw error;
    }
  }

  /** The message was taken: the uploads can no longer be removed. */
  markSent(prepared: PreparedAttachments, messageId: string): void {
    this.uploads.markSent(
      prepared.rows.map((row) => row.id),
      messageId,
    );
  }

  /** The message is settled (sent or given up): the uploads may be used by another message. */
  finish(prepared: PreparedAttachments): void {
    this.uploads.unreserve(prepared.rows.map((row) => row.id));
  }

  /** A launch failed: its uploads go back to `staged/` so a retry can bind them again. */
  async release(prepared: PreparedAttachments, sessionId: string): Promise<void> {
    for (const row of prepared.rows) {
      await this.uploads.unbind(row.id, sessionId).catch(() => undefined);
    }
  }
}
