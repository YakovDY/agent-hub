import { describe, expect, it } from "vitest";
import {
  anchorPositions,
  classifyChange,
  isNearEnd,
  itemScrollTop,
  keepPosition,
  neighbourAnchor,
  searchable,
  signatureOf,
} from "./conversation-scroll.ts";

const sig = (ids: string[]) => signatureOf(ids.map((itemId) => ({ itemId })));

describe("conversation scroll decisions", () => {
  it("follows within 80 px of the end only", () => {
    expect(isNearEnd({ scrollTop: 920, clientHeight: 100, scrollHeight: 1100 })).toBe(true);
    expect(isNearEnd({ scrollTop: 900, clientHeight: 100, scrollHeight: 1100 })).toBe(false);
    expect(isNearEnd({ scrollTop: 0, clientHeight: 100, scrollHeight: 100 })).toBe(true);
  });

  it("tells initial, prepend, append, replace and none apart", () => {
    expect(classifyChange(null, sig(["a", "b"]))).toBe("initial");
    expect(classifyChange(sig([]), sig(["a"]))).toBe("initial");
    expect(classifyChange(sig([]), sig([]))).toBe("none");
    expect(classifyChange(sig(["b", "c"]), sig(["a", "b", "c"]))).toBe("prepend");
    expect(classifyChange(sig(["a", "b"]), sig(["a", "b", "c"]))).toBe("append");
    expect(classifyChange(sig(["a", "b"]), sig(["a", "b"]))).toBe("none");
    expect(classifyChange(sig(["a", "b"]), sig(["x", "y"]))).toBe("replace");
    expect(classifyChange(sig(["a"]), sig([]))).toBe("replace");
  });

  it("keeps the message being read where it was when older items go on top", () => {
    expect(keepPosition({ scrollTop: 40, scrollHeight: 1000 }, 1600)).toBe(640);
  });

  it("scrolls an item near the top, never above zero", () => {
    expect(itemScrollTop(300, 100, 500)).toBe(692);
    expect(itemScrollTop(100, 100, 0)).toBe(0);
  });

  it("places entries that are not held as older or newer", () => {
    const outline = ["u1", "u2", "u3", "u4"].map((itemId, i) => ({
      itemId,
      at: `2026-01-0${i + 1}T00:00:00Z`,
    }));
    const held = new Map([["u2", 100]]);
    const positions = anchorPositions(outline, held, "2026-01-02T12:00:00Z");
    expect(positions.get("u1")).toBe(Number.NEGATIVE_INFINITY);
    expect(positions.get("u2")).toBe(100);
    expect(positions.get("u3")).toBe(Number.POSITIVE_INFINITY);
    // No entry held: the time against the newest held item decides.
    const none = anchorPositions(outline, new Map(), "2026-01-02T12:00:00Z");
    expect([none.get("u2"), none.get("u3")]).toEqual([
      Number.NEGATIVE_INFINITY,
      Number.POSITIVE_INFINITY,
    ]);
  });

  it("picks the previous and next user message relative to the view or the last jump", () => {
    const outline = ["u1", "u2", "u3", "u4"];
    const pos = new Map([
      ["u1", Number.NEGATIVE_INFINITY],
      ["u2", 100],
      ["u3", 500],
      ["u4", 900],
    ]);
    const view = (scrollTop: number) => ({ scrollTop, height: 300 });
    expect(neighbourAnchor(outline, pos, view(500), "previous")).toBe("u2");
    expect(neighbourAnchor(outline, pos, view(500), "next")).toBe("u4");
    expect(neighbourAnchor(outline, pos, view(0), "previous")).toBe("u2");
    expect(neighbourAnchor(outline, pos, view(950), "next")).toBeNull();
    expect(neighbourAnchor([], pos, view(0), "previous")).toBeNull();
    // Right after opening at the end: the last message in the last viewport comes first.
    expect(neighbourAnchor(outline, pos, view(700), "previous")).toBe("u4");
    // The view is clamped at the bottom after a jump to u4: move from u4, not from the offset.
    expect(neighbourAnchor(outline, pos, view(850), "next", "u4")).toBeNull();
    expect(neighbourAnchor(outline, pos, view(850), "previous", "u4")).toBe("u3");
    // A jumped-to anchor out of view is forgotten.
    expect(neighbourAnchor(outline, pos, view(0), "next", "u4")).toBe("u2");
    // A newer entry that is not held is reachable with Next.
    const withNewer = new Map(pos).set("u4", Number.POSITIVE_INFINITY);
    expect(neighbourAnchor(outline, withNewer, view(450), "next")).toBe("u3");
    expect(neighbourAnchor(outline, withNewer, view(500), "next")).toBe("u4");
  });

  it("searches only from 2 to 200 characters after trimming", () => {
    expect(searchable("a")).toBe(false);
    expect(searchable("  a ")).toBe(false);
    expect(searchable(" ab ")).toBe(true);
    expect(searchable("x".repeat(201))).toBe(false);
  });
});
