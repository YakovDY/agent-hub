import { z } from "zod";
import { Time } from "./common.ts";

/**
 * FB-62 (upload files into a session) additions to API v1: the upload row the core answers with
 * and the limits every client checks before sending a byte. Metadata only (AD-18): the file's
 * bytes live in the uploads folder of the state dir and never in the store, an event or a log.
 */

/** `upl_` + ULID. The ULID is also the prefix of the stored file name. */
export const UploadId = z.string().regex(/^upl_[0-9A-HJKMNP-TV-Z]{26}$/);
export type UploadId = z.infer<typeof UploadId>;

/** What the core's magic-byte sniffing decided the file is (never the browser's type). Open enum. */
export const UploadKind = z.enum(["image", "video", "pdf", "text", "other"]);
export type UploadKind = z.infer<typeof UploadKind>;

/**
 * Limits (plan D2). Config may lower `totalBytes` and the lifetime, never raise them above
 * these values without a contract change.
 */
export const UPLOAD_LIMITS = Object.freeze({
  /** A video, per file. */
  videoBytes: 200 * 1024 * 1024,
  /** Any other kind, per file. */
  fileBytes: 50 * 1024 * 1024,
  /** Files per message (checked when a message carries them). */
  perMessageFiles: 10,
  /** Bytes per message (checked when a message carries them). */
  perMessageBytes: 300 * 1024 * 1024,
  /** The uploads folder's quota. */
  totalBytes: 2 * 1024 * 1024 * 1024,
  /** Refuse when free disk space after the write would drop under this. */
  freeDiskFloorBytes: 5 * 1024 * 1024 * 1024,
  /** Hours a file is kept, counted from the upload. */
  ttlHours: 12,
  /** Uploads in flight per device; a fourth is 429. */
  inFlightPerDevice: 3,
  /** Safe file name, UTF-8 bytes (extension kept). */
  nameBytes: 100,
});

/**
 * The largest image the hub also shows the model inline (the API's 5 MB base64 cap is 3.75 MiB
 * raw). A larger one goes by path only. FB-62 S2.
 */
export const INLINE_IMAGE_MAX_BYTES = 3.75 * 1024 * 1024;

/** The header that carries the original file name, percent-encoded UTF-8. */
export const UPLOAD_NAME_HEADER = "x-upload-name";

/** `POST /api/v1/uploads` (201): the stored file. `name` is the safe name the agent will see. */
export const Upload = z.object({
  uploadId: UploadId,
  name: z.string(),
  kind: UploadKind,
  /** The sniffed media type (bare). */
  mime: z.string(),
  bytes: z.number().int().min(0),
  /** `null` while staged (the launch form); set once bound to a session. */
  sessionId: z.string().nullable(),
  /** Upload time plus the lifetime: the chat shows the file as expired from here on. */
  expiresAt: Time,
});
export type Upload = z.infer<typeof Upload>;
