/**
 * FB-62 S3: the files the user attached through the hub, under a hub message (desktop and /m/
 * share `ConversationItemView`). An image shows a thumbnail fetched with the device token and
 * shown from a `blob:` URL (the bearer header rules out `<img src>`); every file shows a chip
 * (name, size). At `expiresAt` the chip flips to "термін минув" in an open chat with no server
 * push, and the thumbnail is dropped; the core's own `expired` flag covers early deletion.
 */
import type { ConversationAttachment } from "@agent-hub/contract";
import { useContext, useEffect, useRef, useState } from "react";
import { fetchUploadImage } from "../api/uploads.ts";
import { session } from "../auth/session.ts";
import { formatMegabytes } from "../i18n/format.ts";
import { t } from "../i18n/uk.ts";
import { ProviderContext } from "../providers/context.ts";

/** Longest `setTimeout` delay the browsers honour. */
const MAX_TIMER_MS = 2_147_483_647;

export function isExpired(attachment: ConversationAttachment, now: number): boolean {
  return attachment.expired || Date.parse(attachment.expiresAt) <= now;
}

export function sizeText(bytes: number): string {
  return bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} КБ` : formatMegabytes(bytes);
}

/** The pure view: `thumbs` maps an upload id to a `blob:` URL once fetched. */
export function AttachmentChipsView({
  attachments,
  now,
  thumbs,
}: {
  attachments: readonly ConversationAttachment[];
  now: number;
  thumbs: ReadonlyMap<string, string>;
}) {
  return (
    <ul className="attachments" aria-label={t("attachments.label")}>
      {attachments.map((a) => {
        const expired = isExpired(a, now);
        const thumb = !expired && a.preview ? thumbs.get(a.uploadId) : undefined;
        return (
          <li
            key={a.uploadId}
            className={`attachment${expired ? " attachment-expired" : ""}`}
            data-upload-id={a.uploadId}
          >
            {thumb !== undefined && <img className="attachment-thumb" src={thumb} alt={a.name} />}
            <span className="chip attachment-chip">
              <span className="attachment-name">{a.name}</span>
              <span className="attachment-size">{sizeText(a.bytes)}</span>
              {expired && <span className="attachment-state">{t("attachments.expired")}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Fetches a thumbnail per not-expired image once the list is on screen; revokes on unmount. Those
 * of another computer that could not be read are asked again when its link changes.
 */
function useThumbs(
  attachments: readonly ConversationAttachment[],
  now: number,
  sessionId: string,
  link: string | undefined,
) {
  const [thumbs, setThumbs] = useState<ReadonlyMap<string, string>>(new Map());
  const urls = useRef(new Map<string, string>());
  const wanted = attachments
    .filter((a) => a.preview && !isExpired(a, now))
    .map((a) => a.uploadId)
    .join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: a link that returned asks again
  useEffect(() => {
    let cancelled = false;
    for (const id of wanted === "" ? [] : wanted.split(",")) {
      if (urls.current.has(id)) continue;
      session
        .authed((token) => fetchUploadImage(token, id, { sessionId }))
        .then((blob) => {
          if (cancelled) return;
          urls.current.set(id, URL.createObjectURL(blob));
          setThumbs(new Map(urls.current));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [wanted, sessionId, link]);
  useEffect(
    () => () => {
      for (const url of urls.current.values()) URL.revokeObjectURL(url);
      urls.current.clear();
    },
    [],
  );
  return thumbs;
}

/** Re-renders at the next `expiresAt` among the files still valid. */
function useExpiryClock(attachments: readonly ConversationAttachment[]): number {
  const [now, setNow] = useState(() => Date.now());
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` re-arms the timer for the next expiry after each tick
  useEffect(() => {
    const current = Date.now();
    const next = attachments
      .filter((a) => !a.expired)
      .map((a) => Date.parse(a.expiresAt))
      .filter((at) => at > current)
      .sort((a, b) => a - b)[0];
    if (next === undefined) {
      setNow(current);
      return;
    }
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - current + 50, MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [attachments, now]);
  return now;
}

export function AttachmentChips({
  attachments,
  sessionId,
}: {
  attachments: readonly ConversationAttachment[];
  sessionId: string;
}) {
  const now = useExpiryClock(attachments);
  const link = useContext(ProviderContext)?.machine?.link;
  const thumbs = useThumbs(attachments, now, sessionId, link);
  return <AttachmentChipsView attachments={attachments} now={now} thumbs={thumbs} />;
}
