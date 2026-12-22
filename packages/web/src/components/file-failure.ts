/**
 * FB-83 R6: what a failed file operation of another computer means, by the core's code, with
 * the user's name for the computer. Null: the words are those of a file of this computer.
 */
import { CutDownload } from "../api/artifacts.ts";
import { ApiError } from "../api/client.ts";
import { t } from "../i18n/uk.ts";

type FarKey =
  | "files.far.away"
  | "files.far.cut"
  | "files.far.update"
  | "files.far.quota"
  | "files.far.failed"
  | "files.far.gone"
  | "files.far.sent";

const FAR: Readonly<Record<string, FarKey>> = {
  machine_offline: "files.far.away",
  machine_unreachable: "files.far.away",
  machine_outdated: "files.far.update",
  transfer_interrupted: "files.far.cut",
  channel_failed: "files.far.failed",
  upload_quota: "files.far.quota",
  upload_not_found: "files.far.gone",
  upload_sent: "files.far.sent",
  upload_bound_elsewhere: "files.far.sent",
};

export function farFileText(error: unknown, name: string): string | null {
  if (error instanceof CutDownload) return t("files.far.cut", { name });
  if (!(error instanceof ApiError)) return null;
  // A link that is down and a hub too old may say so in `details.reason`.
  const reason = error.details?.reason;
  const code = reason === "machine_offline" || reason === "machine_outdated" ? reason : error.code;
  const key = Object.hasOwn(FAR, code) ? FAR[code] : undefined;
  return key === undefined ? null : t(key, { name });
}

/** The refusals of a message or a launch that are about its files. */
export function sendFileText(error: unknown, name: string): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code.startsWith("upload_") || error.code === "transfer_interrupted") {
    if (error.code === "upload_expired") return t("files.far.gone", { name });
    if (error.code === "upload_too_large") return t("attach.err.tooLarge");
    return farFileText(error, name);
  }
  return null;
}
