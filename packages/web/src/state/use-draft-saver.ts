/** FB-79: saves a composer's draft while the user types, and once more when it goes away. */
import { useEffect, useRef } from "react";
import { DRAFT_SAVE_DELAY_MS, type DraftUpload, saveDraft } from "./drafts.ts";

/**
 * Debounced save of `text` and `uploads` under `sessionId` (none: no drafts). The composer is
 * keyed by session, so leaving a chat unmounts it and the cleanup writes what was typed last,
 * before the debounce could. The returned `discard` is for a composer that goes away because
 * its text was delivered: it keeps that last write from bringing the draft back.
 */
export function useDraftSaver(
  sessionId: string | undefined,
  text: string,
  uploads: readonly DraftUpload[],
): () => void {
  const latest = useRef({ text, uploads });
  latest.current = { text, uploads };
  const discarded = useRef(false);
  const uploadsKey = uploads.map((u) => u.uploadId).join(",");

  // biome-ignore lint/correctness/useExhaustiveDependencies: `uploadsKey` stands for `uploads`.
  useEffect(() => {
    if (sessionId === undefined) return;
    // New text is worth keeping again.
    discarded.current = false;
    const timer = setTimeout(() => saveDraft(sessionId, latest.current), DRAFT_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [sessionId, text, uploadsKey]);

  useEffect(() => {
    if (sessionId === undefined) return;
    return () => {
      if (!discarded.current) saveDraft(sessionId, latest.current);
    };
  }, [sessionId]);
  return () => {
    discarded.current = true;
  };
}
