/**
 * FB-62 S4: owns the files of one composer (or the launch form): checks them against the
 * limits, uploads each at once (two at a time; the core allows three per device), keeps the
 * strip state, and lets Send wait for the uploads. The network and the `blob:` URLs come in
 * through `deps`, so the logic runs without a DOM.
 */
import type { Upload } from "@agent-hub/contract";
import { ApiError } from "../api/client.ts";
import { t } from "../i18n/uk.ts";
import type { DraftUpload } from "../state/drafts.ts";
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
  /** FB-79: reads a restored image back (to show it and to learn it still exists). */
  probeImage?(uploadId: string): Promise<Blob>;
  createPreview(file: Blob): string;
  revokePreview(url: string): void;
}

export interface ControllerOptions {
  /** FB-83 R6: the name of the other computer the files go to; null or absent: this one. */
  machine?: () => string | null;
  /** The files stay on that computer for the draft when the composer goes away. */
  keep?: boolean;
}

/**
 * A cancelled upload of another computer holds its place for a moment, so the next one may be
 * refused as one too many: these waits are tried before it is said.
 */
const BUSY_WAITS_MS = [500, 1000, 2000];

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

  private disposed = false;

  /** `restored`: the uploads of a saved draft (FB-79), shown as done until checked. */
  private readonly options: ControllerOptions;

  constructor(
    deps: UploadDeps,
    sessionId: string | null,
    restored: readonly DraftUpload[] = [],
    options: ControllerOptions = {},
  ) {
    this.options = options;
    this.deps = deps;
    this.sessionId = sessionId;
    this.items = restored.map((u) => ({
      localId: `local-${++this.serial}`,
      name: u.name,
      bytes: u.bytes,
      mime: "",
      status: "done" as const,
      loaded: u.bytes,
      uploadId: u.uploadId,
      kind: u.kind,
      unverified: true,
    }));
  }

  /**
   * FB-79: confirms the restored images still exist (and gives them a thumbnail); a file the
   * core lost shows as expired. Other kinds cannot be told cheaply: they stay until a send
   * reports `upload_expired` or `upload_not_found` (`expireUnverified`).
   */
  verifyRestored(): void {
    this.disposed = false;
    const probe = this.deps.probeImage;
    if (!probe) return;
    for (const item of this.items) {
      if (!item.unverified || item.kind !== "image" || item.uploadId === undefined) continue;
      const { localId, uploadId } = item;
      probe(uploadId).then(
        (blob) => {
          if (this.disposed || !this.items.some((i) => i.localId === localId)) return;
          this.dispatch({ type: "verified", localId, previewUrl: this.deps.createPreview(blob) });
        },
        (failure) => {
          if (this.disposed) return;
          if (
            failure instanceof ApiError &&
            (failure.code === "upload_not_found" || failure.code === "upload_expired")
          ) {
            this.dispatch({ type: "expire", localIds: [localId] });
          }
        },
      );
    }
  }

  /** A send said an upload is gone without naming it: the unchecked restored files expire. */
  expireUnverified(): void {
    this.dispatch({
      type: "expire",
      localIds: this.items.filter((i) => i.unverified).map((i) => i.localId),
    });
  }

  /** The uploaded files worth keeping in the draft (in-flight, failed and expired ones are not). */
  draftUploads(): DraftUpload[] {
    return this.items.flatMap((i) =>
      i.status === "done" && i.uploadId !== undefined
        ? [
            {
              uploadId: i.uploadId,
              name: i.name,
              kind: i.kind ?? "other",
              bytes: i.bytes,
              previewable: i.kind === "image",
            },
          ]
        : [],
    );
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
      const upload = await this.sendOne(localId, entry);
      if (entry.abort.signal.aborted) {
        // Removed while the last bytes were landing: the core holds a file nobody wants.
        void this.deps.discard(upload.uploadId).catch(() => {});
      } else {
        this.dispatch({ type: "done", localId, uploadId: upload.uploadId, kind: upload.kind });
      }
    } catch (failure) {
      if (!entry.abort.signal.aborted) {
        const error = uploadFailureText(failure, this.options.machine?.() ?? null);
        this.dispatch({ type: "fail", localId, error });
      }
    } finally {
      this.active -= 1;
      entry.settle();
      this.pump();
    }
  }

  private async sendOne(localId: string, entry: Entry): Promise<Upload> {
    const waits = [...BUSY_WAITS_MS];
    for (;;) {
      try {
        return await this.deps.upload(
          entry.file,
          this.sessionId,
          (loaded) => this.dispatch({ type: "progress", localId, loaded }),
          entry.abort.signal,
        );
      } catch (failure) {
        const busy = failure instanceof ApiError && failure.code === "rate_limited";
        const wait = busy && this.options.machine?.() != null ? waits.shift() : undefined;
        if (wait === undefined || entry.abort.signal.aborted) throw failure;
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (entry.abort.signal.aborted) throw failure;
      }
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

  /**
   * The composer goes away unsent: abort what runs and let go of the previews. A chat's
   * finished uploads stay for its draft (FB-79; they expire by themselves), and so do those of
   * a launch form of another computer (FB-83 R6); a launch form of this one has no draft, so
   * it deletes them (best effort).
   */
  dispose(): void {
    this.disposed = true;
    const keep = this.sessionId !== null || this.options.keep === true;
    for (const item of this.items) {
      if (keep && item.status === "done") {
        if (item.previewUrl !== undefined) this.deps.revokePreview(item.previewUrl);
      } else this.forget(item, true);
    }
    for (const entry of this.entries.values()) entry.abort.abort();
    this.queue.length = 0;
    if (!keep) this.dispatch({ type: "clear" });
  }
}
