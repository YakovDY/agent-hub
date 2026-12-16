/**
 * FB-62 S4: the composer's attachment UI, shared by the conversation composer (desktop and
 * /m/) and the launch form: an icon-only attach button (a hidden multi-file input without
 * `capture`, so phones offer the camera roll, the camera and files), drag-and-drop and paste
 * handlers, and the strip with a preview, name, size, progress, error and a remove button.
 */
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { deleteUpload, fetchUploadImage, uploadFile } from "../api/uploads.ts";
import { session } from "../auth/session.ts";
import { t } from "../i18n/uk.ts";
import type { DraftUpload } from "../state/drafts.ts";
import { sizeText } from "./AttachmentChips.tsx";
import { AttachmentController, type UploadDeps } from "./attachments-controller.ts";
import {
  type AttachmentItem,
  dragHasFiles,
  pastedFiles,
  progressPercent,
} from "./attachments-model.ts";

const realDeps: UploadDeps = {
  upload: (file, sessionId, onProgress, signal) =>
    session.authed((token) => uploadFile(token, file, { sessionId, onProgress, signal })),
  probeImage: (uploadId) => session.authed((token) => fetchUploadImage(token, uploadId)),
  discard: (uploadId) => session.authed((token) => deleteUpload(token, uploadId)),
  createPreview: (file) => URL.createObjectURL(file),
  revokePreview: (url) => URL.revokeObjectURL(url),
};

/**
 * The controller of one composer: `sessionId` null stages uploads for a launch. A new session
 * or an unmount aborts running uploads and revokes the previews. The launch form (`null`)
 * deletes its finished files then; a chat keeps them for its draft (FB-79), and `restored`
 * (the draft's uploads) start as done chips that are checked against the core.
 */
export function useAttachments(
  sessionId: string | null,
  restored?: readonly DraftUpload[],
): {
  controller: AttachmentController;
  items: readonly AttachmentItem[];
} {
  const controller = useMemo(
    () => new AttachmentController(realDeps, sessionId, restored),
    [sessionId, restored],
  );
  useEffect(() => {
    controller.verifyRestored();
    return () => controller.dispose();
  }, [controller]);
  const items = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  return { controller, items };
}

const PAPERCLIP = (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
    <path
      d="M21 11.5 12.5 20a5.5 5.5 0 0 1-7.8-7.8l9-9a3.7 3.7 0 0 1 5.2 5.2l-9 9a1.8 1.8 0 0 1-2.6-2.6l8.2-8.2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** The icon-only attach control; the label and tooltip carry the words. */
export function AttachButton({
  onFiles,
  disabled = false,
  accept,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  /** FB-49: narrows the picker (`image/*` for an agent that takes images only). */
  accept?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  function picked(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    // Reset so picking the same file again fires `change`.
    event.target.value = "";
    if (files.length > 0) onFiles(files);
  }
  return (
    <>
      <button
        type="button"
        className="attach-button has-tip tip-start"
        aria-label={t("attach.button")}
        data-tip={t("attach.button")}
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        {PAPERCLIP}
      </button>
      {/* No `capture`: iOS and Android then offer the library, the camera and files. */}
      <input
        ref={input}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={picked}
        {...(accept !== undefined ? { accept } : {})}
      />
    </>
  );
}

/** Drop and paste handlers for the composer's form; `dragging` shows the drop outline. */
export function useFileDrop(onFiles: (files: File[]) => void, enabled: boolean) {
  const [dragging, setDragging] = useState(false);
  if (!enabled) return { dragging: false, handlers: {} };
  return {
    dragging,
    handlers: {
      onDragOver(event: DragEvent) {
        if (!dragHasFiles(event.dataTransfer?.types)) return;
        event.preventDefault();
        setDragging(true);
      },
      onDragLeave(event: DragEvent) {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      },
      onDrop(event: DragEvent) {
        if (!dragHasFiles(event.dataTransfer?.types)) return;
        event.preventDefault();
        setDragging(false);
        onFiles([...event.dataTransfer.files]);
      },
      onPaste(event: ClipboardEvent) {
        const files = pastedFiles(
          [...event.clipboardData.files],
          event.clipboardData.getData("text/plain"),
        );
        if (files.length === 0) return;
        event.preventDefault();
        onFiles(files);
      },
    },
  };
}

/** The strip: one row of chips that scrolls sideways on a narrow screen. */
export function AttachmentStripView({
  items,
  onRemove,
}: {
  items: readonly AttachmentItem[];
  onRemove: (localId: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="attach-strip" aria-label={t("attach.stripLabel")}>
      {items.map((item) => (
        <li
          key={item.localId}
          className={`attach-item attach-${item.status}`}
          data-local-id={item.localId}
        >
          {item.previewUrl !== undefined ? (
            <img className="attach-preview" src={item.previewUrl} alt="" />
          ) : (
            <span className="attach-preview attach-file-icon" aria-hidden="true">
              {PAPERCLIP}
            </span>
          )}
          <span className="attach-text">
            <span className="attach-name" title={item.name}>
              {item.name}
            </span>
            <span className="attach-meta muted small">{sizeText(item.bytes)}</span>
            {item.status === "uploading" && (
              <progress
                className="attach-progress"
                max={100}
                value={progressPercent(item)}
                aria-label={t("attach.uploading", { percent: progressPercent(item) })}
              />
            )}
            {(item.status === "failed" || item.status === "expired") && (
              <span className="error small attach-error" role="alert">
                {item.error}
              </span>
            )}
          </span>
          <button
            type="button"
            className="attach-remove"
            aria-label={t("attach.remove", { name: item.name })}
            title={t("attach.remove", { name: item.name })}
            onClick={() => onRemove(item.localId)}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}
