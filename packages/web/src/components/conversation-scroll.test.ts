import { describe, expect, it } from "vitest";
import {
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

  it("picks the previous and next user message relative to the viewport", () => {
    const outline = ["u1", "u2", "u3", "u4"];
    // u1 is not held (older than everything loaded).
    const tops = new Map([
      ["u2", 100],
      ["u3", 500],
      ["u4", 900],
    ]);
    expect(neighbourAnchor(outline, tops, 500, "previous")).toBe("u2");
    expect(neighbourAnchor(outline, tops, 500, "next")).toBe("u4");
    expect(neighbourAnchor(outline, tops, 0, "previous")).toBe("u1");
    expect(neighbourAnchor(outline, tops, 950, "next")).toBeNull();
    expect(neighbourAnchor([], tops, 0, "previous")).toBeNull();
    expect(neighbourAnchor(["u2"], tops, 100, "previous")).toBeNull();
  });

  it("searches only from 2 to 200 characters after trimming", () => {
    expect(searchable("a")).toBe(false);
    expect(searchable("  a ")).toBe(false);
    expect(searchable(" ab ")).toBe(true);
    expect(searchable("x".repeat(201))).toBe(false);
  });
});
