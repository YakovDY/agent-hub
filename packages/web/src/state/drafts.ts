/**
 * FB-79: composer drafts per session. The text and the already-uploaded files of a chat's
 * composer live in the browser's `localStorage` under the session id, so they survive leaving
 * the chat, a reload, a project turned off and on, and a removal returned through History (the
 * session id is the same each time). A draft belongs to this device. Every function here is
 * best effort: storage that is missing, full or corrupt never throws, the composer just works
 * without drafts.
 */
import { UPLOAD_LIMITS } from "@agent-hub/contract";

export const DRAFT_KEY_PREFIX = "agent-hub:draft:";
/** The store keeps this many drafts, the most recently edited first. */
export const MAX_DRAFTS = 50;
/** A draft nobody touched for this long is dropped. */
export const MAX_DRAFT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Debounce of the save while the user types. */
export const DRAFT_SAVE_DELAY_MS = 300;

/** One uploaded file of a draft: enough to show a chip and to send the upload id. */
export interface DraftUpload {
  uploadId: string;
  name: string;
  kind: string;
  bytes: number;
  /** An image the core can serve back for a thumbnail (and for the still-there check). */
  previewable: boolean;
}

/** FB-83 R5: what became of a command whose answer was lost, once it cannot be found out more. */
export type DraftNotice = "never" | "unknown";

export interface Draft {
  text: string;
  uploads: DraftUpload[];
  updatedAt: number;
  /** FB-83 R5: a command of another computer sent with this text and not settled yet. */
  pending?: { commandId: string };
  notice?: DraftNotice;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

function defaultStore(): Store | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function keyOf(sessionId: string): string {
  return `${DRAFT_KEY_PREFIX}${sessionId}`;
}

function parseUpload(value: unknown): DraftUpload | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.uploadId !== "string" ||
    v.uploadId === "" ||
    typeof v.name !== "string" ||
    typeof v.kind !== "string" ||
    typeof v.bytes !== "number" ||
    !Number.isFinite(v.bytes) ||
    typeof v.previewable !== "boolean"
  ) {
    return null;
  }
  return {
    uploadId: v.uploadId,
    name: v.name,
    kind: v.kind,
    bytes: v.bytes,
    previewable: v.previewable,
  };
}

/** The stored string as a draft, or null when it is not one (corrupt values are dropped). */
export function parseDraft(raw: string | null): Draft | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const v = value as Record<string, unknown>;
    if (typeof v.text !== "string" || typeof v.updatedAt !== "number") return null;
    if (!Number.isFinite(v.updatedAt) || !Array.isArray(v.uploads)) return null;
    const uploads = v.uploads
      .slice(0, UPLOAD_LIMITS.perMessageFiles)
      .flatMap((u) => parseUpload(u) ?? []);
    const id = (v.pending as { commandId?: unknown } | undefined)?.commandId;
    return {
      text: v.text,
      uploads,
      updatedAt: v.updatedAt,
      ...(typeof id === "string" && id !== "" ? { pending: { commandId: id } } : {}),
      ...(v.notice === "never" || v.notice === "unknown" ? { notice: v.notice } : {}),
    };
  } catch {
    return null;
  }
}

export function isEmptyDraft(draft: { text: string; uploads: readonly unknown[] }): boolean {
  return draft.text.trim() === "" && draft.uploads.length === 0;
}

/** The draft of `sessionId`, or null (none, expired by age, corrupt or no storage). */
export function loadDraft(
  sessionId: string,
  now: number = Date.now(),
  store: Store | null = defaultStore(),
): Draft | null {
  if (store === null) return null;
  try {
    const key = keyOf(sessionId);
    const draft = parseDraft(store.getItem(key));
    const gone =
      draft === null ||
      now - draft.updatedAt > MAX_DRAFT_AGE_MS ||
      (isEmptyDraft(draft) && draft.pending === undefined);
    if (gone) {
      if (store.getItem(key) !== null) store.removeItem(key);
      return null;
    }
    return draft;
  } catch {
    return null;
  }
}

export function removeDraft(sessionId: string, store: Store | null = defaultStore()): void {
  if (store === null) return;
  try {
    store.removeItem(keyOf(sessionId));
  } catch {
    // Storage unavailable: nothing to remove.
  }
}

/** Drops corrupt and old drafts and all but the newest `MAX_DRAFTS - 1` other drafts. */
function prune(store: Store, keep: string, now: number): void {
  const found: { key: string; updatedAt: number }[] = [];
  const doomed: string[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key === null || !key.startsWith(DRAFT_KEY_PREFIX) || key === keep) continue;
    const draft = parseDraft(store.getItem(key));
    if (draft === null || now - draft.updatedAt > MAX_DRAFT_AGE_MS) doomed.push(key);
    // An unsettled command is never pushed out by newer drafts.
    else if (draft.pending === undefined) found.push({ key, updatedAt: draft.updatedAt });
  }
  found.sort((a, b) => b.updatedAt - a.updatedAt);
  for (const extra of found.slice(MAX_DRAFTS - 1)) doomed.push(extra.key);
  for (const key of doomed) store.removeItem(key);
}

function writeDraft(sessionId: string, draft: Draft, now: number, store: Store): void {
  prune(store, keyOf(sessionId), now);
  store.setItem(keyOf(sessionId), JSON.stringify(draft));
}

/**
 * Stores the draft of `sessionId`; an empty one removes the key. A pending command and its
 * notice stay with it. A full or unavailable storage is ignored (the draft is lost, the
 * composer is not).
 */
export function saveDraft(
  sessionId: string,
  value: { text: string; uploads: readonly DraftUpload[] },
  now: number = Date.now(),
  store: Store | null = defaultStore(),
): void {
  if (store === null) return;
  try {
    const held = parseDraft(store.getItem(keyOf(sessionId)));
    // While a command is unsettled its text is the one that was sent: nothing replaces it.
    if (held?.pending !== undefined) return;
    if (isEmptyDraft(value)) {
      store.removeItem(keyOf(sessionId));
      return;
    }
    writeDraft(
      sessionId,
      {
        text: value.text,
        uploads: [...value.uploads],
        updatedAt: now,
        ...(held?.notice === undefined ? {} : { notice: held.notice }),
      },
      now,
      store,
    );
  } catch {
    // Quota or private mode: carry on without a draft.
  }
}

/** FB-83 R5: keeps `text` and its files with the id of the command about to be sent. */
export function holdDraft(
  sessionId: string,
  text: string,
  commandId: string,
  now: number = Date.now(),
  store: Store | null = defaultStore(),
  uploads: readonly DraftUpload[] = [],
): void {
  if (store === null) return;
  try {
    writeDraft(
      sessionId,
      { text, uploads: [...uploads], updatedAt: now, pending: { commandId } },
      now,
      store,
    );
  } catch {
    // Quota or private mode: the id lives in memory only.
  }
}

/** FB-83 R5: the command is settled and its text stays; `notice` says what is known. */
export function releaseDraft(
  sessionId: string,
  notice: DraftNotice | null,
  now: number = Date.now(),
  store: Store | null = defaultStore(),
): void {
  if (store === null) return;
  try {
    const held = parseDraft(store.getItem(keyOf(sessionId)));
    if (held === null) return;
    const { pending: _pending, notice: _notice, ...rest } = held;
    if (isEmptyDraft(rest)) {
      store.removeItem(keyOf(sessionId));
      return;
    }
    writeDraft(sessionId, { ...rest, ...(notice ? { notice } : {}) }, now, store);
  } catch {
    // Storage unavailable: nothing was held.
  }
}
