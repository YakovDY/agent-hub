/**
 * FB-62 S4: owns the files of one composer (or the launch form): checks them against the
 * limits, uploads each at once (two at a time; the core allows three per device), keeps the
 * strip state, and lets Send wait for the uploads. The network and the `blob:` URLs come in
 * through `deps`, so the logic runs without a DOM.
 */
import type { Upload } from "@agent-hub/contract";
import { t } from "../i18n/uk.ts";
import {
  type AttachmentAction,
  type AttachmentItem,
  AttachmentsFailed,
  attachmentsReducer,
  checkFiles,
  isImageType,
  uploadFailureText,
} from "./attachments-model.ts";

export interface UploadDeps {
  /** One raw-body upload; `sessionId` null stages it for a launch. */
  upload(
    file: File,
    sessionId: string | null,
    onProgress: (loaded: number) => void,
    signal: AbortSignal,
  ): Promise<Upload>;
  /** `DELETE /api/v1/uploads/:id`, best effort. */
  discard(uploadId: string): Promise<void>;
  createPreview(file: File): string;
  revokePreview(url: string): void;
}

/** Concurrent uploads from one composer. */
const CONCURRENCY = 2;

interface Entry {
  file: File;
  abort: AbortController;
  /** Settles when the upload ended one way or the other (never rejects). */
  finished: Promise<void>;
  settle: () => void;
  started: boolean;
}

export class AttachmentController {
  private items: readonly AttachmentItem[] = [];
  private readonly entries = new Map<string, Entry>();
  private readonly queue: string[] = [];
  private active = 0;
  private serial = 0;
  private readonly listeners = new Set<() => void>();

  private readonly deps: UploadDeps;
  private readonly sessionId: string | null;

  constructor(deps: UploadDeps, sessionId: string | null) {
    this.deps = deps;
    this.sessionId = sessionId;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): readonly AttachmentItem[] => this.items;

  private dispatch(action: AttachmentAction): void {
    const next = attachmentsReducer(this.items, action);
    if (next === this.items) return;
    this.items = next;
    for (const listener of [...this.listeners]) listener();
  }

  /** Adds files: refused ones appear as failed items with the reason, the rest start uploading. */
  add(files: readonly File[]): void {
    const verdicts = checkFiles(this.items, files);
    const added: AttachmentItem[] = [];
    files.forEach((file, index) => {
      const localId = `local-${++this.serial}`;
      const refusal = verdicts[index] ?? null;
      const item: AttachmentItem = {
        localId,
        name: file.name || t("attach.unnamed"),
        bytes: file.size,
        mime: file.type,
        status: refusal === null ? "uploading" : "failed",
        loaded: 0,
        ...(refusal === null ? {} : { error: refusal }),
      };
      if (refusal === null && isImageType(file.type)) {
        item.previewUrl = this.deps.createPreview(file);
      }
      added.push(item);
      if (refusal === null) {
        let settle = () => {};
        const finished = new Promise<void>((resolve) => {
          settle = resolve;
        });
        this.entries.set(localId, {
          file,
          abort: new AbortController(),
          finished,
          settle,
          started: false,
        });
        this.queue.push(localId);
      }
    });
    if (added.length === 0) return;
    this.dispatch({ type: "add", items: added });
    this.pump();
  }

  private pump(): void {
    while (this.active < CONCURRENCY) {
      const localId = this.queue.shift();
      if (localId === undefined) return;
      const entry = this.entries.get(localId);
      if (!entry || entry.abort.signal.aborted) continue;
      this.active += 1;
      entry.started = true;
      void this.run(localId, entry);
    }
  }

  private async run(localId: string, entry: Entry): Promise<void> {
    try {
      const upload = await this.deps.upload(
        entry.file,
        this.sessionId,
        (loaded) => this.dispatch({ type: "progress", localId, loaded }),
        entry.abort.signal,
      );
      if (entry.abort.signal.aborted) {
        // Removed while the last bytes were landing: the core holds a file nobody wants.
        void this.deps.discard(upload.uploadId).catch(() => {});
      } else {
        this.dispatch({ type: "done", localId, uploadId: upload.uploadId });
      }
    } catch (failure) {
      if (!entry.abort.signal.aborted) {
        this.dispatch({ type: "fail", localId, error: uploadFailureText(failure) });
      }
    } finally {
      this.active -= 1;
      entry.settle();
      this.pump();
    }
  }

  /** The user removed a file before sending: abort it or delete the finished upload. */
  remove(localId: string): void {
    const item = this.items.find((i) => i.localId === localId);
    if (!item) return;
    this.forget(item, true);
    this.dispatch({ type: "remove", localId });
  }

  private forget(item: AttachmentItem, discard: boolean): void {
    const entry = this.entries.get(item.localId);
    if (entry) {
      entry.abort.abort();
      entry.settle();
      this.entries.delete(item.localId);
    }
    if (discard && item.uploadId !== undefined) {
      void this.deps.discard(item.uploadId).catch(() => {});
    }
    if (item.previewUrl !== undefined) this.deps.revokePreview(item.previewUrl);
  }

  /**
   * Waits for the uploads in flight and returns the upload ids to send, in the order added.
   * Throws `AttachmentsFailed` when a file failed: the user removes it first.
   */
  async ready(): Promise<string[]> {
    await Promise.all([...this.entries.values()].map((entry) => entry.finished));
    if (this.items.some((i) => i.status !== "done")) {
      throw new AttachmentsFailed(t("attach.sendBlocked"));
    }
    return this.items.flatMap((i) => (i.uploadId === undefined ? [] : [i.uploadId]));
  }

  /** After a successful send the files belong to the message: forget them, delete nothing. */
  clear(): void {
    for (const item of this.items) this.forget(item, false);
    this.dispatch({ type: "clear" });
  }

  /** The composer goes away unsent: abort what runs and delete what finished (best effort). */
  dispose(): void {
    for (const item of this.items) this.forget(item, true);
    this.queue.length = 0;
    this.dispatch({ type: "clear" });
  }
}
