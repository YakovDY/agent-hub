import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DRAFT_KEY_PREFIX,
  type DraftUpload,
  loadDraft,
  MAX_DRAFT_AGE_MS,
  MAX_DRAFTS,
  removeDraft,
  saveDraft,
} from "./drafts.ts";
import { memoryStorage, throwingStorage } from "./drafts-test-storage.ts";

const upload: DraftUpload = {
  uploadId: "upl_A",
  name: "a.png",
  kind: "image",
  bytes: 10,
  previewable: true,
};
const NOW = 1_800_000_000_000;

afterEach(() => vi.unstubAllGlobals());

describe("draft store", () => {
  it("round-trips text and uploads under the session id (leave and return, reload)", () => {
    const store = memoryStorage();
    saveDraft("sess-1", { text: "hello", uploads: [upload] }, NOW, store);
    expect(store.getItem(`${DRAFT_KEY_PREFIX}sess-1`)).not.toBeNull();
    expect(loadDraft("sess-1", NOW + 1000, store)).toEqual({
      text: "hello",
      uploads: [upload],
      updatedAt: NOW,
    });
    // The same id after a project off/on, a removal and a return through History.
    expect(loadDraft("sess-1", NOW + 5 * 24 * 3600 * 1000, store)?.text).toBe("hello");
    expect(loadDraft("sess-2", NOW, store)).toBeNull();
  });

  it("removes the key when the draft becomes empty, and on removeDraft (after a send)", () => {
    const store = memoryStorage();
    saveDraft("s", { text: "x", uploads: [] }, NOW, store);
    saveDraft("s", { text: "  ", uploads: [] }, NOW, store);
    expect(store.length).toBe(0);
    saveDraft("s", { text: "", uploads: [upload] }, NOW, store);
    expect(store.length).toBe(1);
    removeDraft("s", store);
    expect(store.length).toBe(0);
  });

  it("drops corrupt, wrongly shaped and expired values", () => {
    const store = memoryStorage({
      [`${DRAFT_KEY_PREFIX}a`]: "{not json",
      [`${DRAFT_KEY_PREFIX}b`]: JSON.stringify({ text: 5, uploads: [], updatedAt: NOW }),
      [`${DRAFT_KEY_PREFIX}c`]: JSON.stringify({
        text: "old",
        uploads: [],
        updatedAt: NOW - MAX_DRAFT_AGE_MS - 1,
      }),
      [`${DRAFT_KEY_PREFIX}d`]: JSON.stringify({
        text: "ok",
        uploads: [upload, { uploadId: 3 }, null],
        updatedAt: NOW,
      }),
    });
    expect(loadDraft("a", NOW, store)).toBeNull();
    expect(loadDraft("b", NOW, store)).toBeNull();
    expect(loadDraft("c", NOW, store)).toBeNull();
    expect(store.length).toBe(1);
    expect(loadDraft("d", NOW, store)?.uploads).toEqual([upload]);
  });

  it("caps the store: the newest drafts stay, old and corrupt ones go", () => {
    const store = memoryStorage({ [`${DRAFT_KEY_PREFIX}bad`]: "zzz", other: "keep" });
    for (let i = 0; i < MAX_DRAFTS + 10; i += 1) {
      saveDraft(`s${i}`, { text: `t${i}`, uploads: [] }, NOW + i, store);
    }
    const keys = [...Array(store.length).keys()].map((i) => store.key(i) ?? "");
    const drafts = keys.filter((k) => k.startsWith(DRAFT_KEY_PREFIX));
    expect(drafts).toHaveLength(MAX_DRAFTS);
    expect(store.getItem("other")).toBe("keep");
    expect(store.getItem(`${DRAFT_KEY_PREFIX}bad`)).toBeNull();
    expect(store.getItem(`${DRAFT_KEY_PREFIX}s${MAX_DRAFTS + 9}`)).not.toBeNull();
    expect(store.getItem(`${DRAFT_KEY_PREFIX}s0`)).toBeNull();
  });

  it("never throws when the storage is full or unavailable", () => {
    const full = memoryStorage();
    full.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    expect(() => saveDraft("s", { text: "x".repeat(100), uploads: [] }, NOW, full)).not.toThrow();
    const locked = throwingStorage();
    expect(() => saveDraft("s", { text: "x", uploads: [] }, NOW, locked)).not.toThrow();
    expect(loadDraft("s", NOW, locked)).toBeNull();
    expect(() => removeDraft("s", locked)).not.toThrow();
    // No storage at all (the default lookup finds none).
    vi.stubGlobal("localStorage", undefined);
    expect(loadDraft("s")).toBeNull();
    expect(() => saveDraft("s", { text: "x", uploads: [] })).not.toThrow();
    // A getter that throws on access.
    vi.unstubAllGlobals();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("denied");
      },
    });
    try {
      expect(loadDraft("s")).toBeNull();
    } finally {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });
});
