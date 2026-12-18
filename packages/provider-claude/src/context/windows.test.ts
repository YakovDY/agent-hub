import { describe, expect, it } from "vitest";
import { ContextWindows } from "./windows.ts";

describe("ContextWindows", () => {
  it("learns, reports a change, and ignores a [1m] suffix in the key", () => {
    const windows = new ContextWindows();
    expect(windows.learn("claude-haiku-5-5", 400000)).toBe(true);
    expect(windows.learn("claude-haiku-5-5", 400000)).toBe(false);
    expect(windows.get("claude-haiku-5-5[1m]")).toBe(400000);
    expect(windows.learn("claude-haiku-5-5[1m]", 1000000)).toBe(true);
    expect(windows.get("claude-haiku-5-5")).toBe(1000000);
    expect(windows.get("other")).toBeNull();
    expect(windows.learn("x", 0)).toBe(false);
    expect(windows.learn("x", 1.5)).toBe(false);
  });
  it("keeps 32 models, oldest dropped", () => {
    const windows = new ContextWindows();
    for (let i = 0; i < 40; i += 1) windows.learn(`m${i}`, 1000 + i);
    expect(windows.toJSON()).toHaveLength(32);
    expect(windows.get("m0")).toBeNull();
    expect(windows.get("m39")).toBe(1039);
  });
  it("round-trips and ignores a malformed stored value", () => {
    const windows = new ContextWindows();
    windows.learn("a", 100);
    windows.learn("b", 200);
    const next = new ContextWindows();
    next.restore(JSON.parse(JSON.stringify(windows)));
    expect(next.toJSON()).toEqual([
      ["a", 100],
      ["b", 200],
    ]);
    for (const bad of ["x", 5, null, { a: 1 }, [["a"]], [["a", "b"]], [[1, 2]]]) {
      const target = new ContextWindows();
      target.restore(bad);
      expect(target.toJSON()).toEqual([]);
    }
  });
});
