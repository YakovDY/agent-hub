/**
 * FB-62 S2: a message's uploads (plan D4). The client sends upload ids; the core checks and binds
 * them (AD-20) and hands the plugin their absolute paths (a client never supplies a path). What
 * the agent is told of them is the plugin's (FB-94). Logs carry counts only.
 */
import { stat } from "node:fs/promises";
import { ErrorCodes } from "@agent-hub/contract";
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

/** A message's uploads, checked and bound. */
export interface PreparedAttachments {
  rows: UploadRow[];
  /** The ids bound just now (they were staged). */
  newlyBound: string[];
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
   * `upload_sent`) and binds them to `sessionId` (a staged one moves into its folder). Throws
   * `UploadError`; on any failure the uploads it bound go back to `staged/` and the reservation
   * is released, so nothing is left half done. Call `finish` when the message is settled.
   */
  async prepare(sessionId: string, ids: readonly string[]): Promise<PreparedAttachments> {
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
      return { rows: bound, newlyBound };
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

  /** Nothing was delivered: what was staged goes back, so a retry can bind it again. */
  async release(prepared: PreparedAttachments, sessionId: string): Promise<void> {
    for (const id of prepared.newlyBound) {
      await this.uploads.unbind(id, sessionId).catch(() => undefined);
    }
  }
}
