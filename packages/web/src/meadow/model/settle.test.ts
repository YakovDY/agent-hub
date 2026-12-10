import { describe, expect, it, vi } from "vitest";
import { Settle } from "./settle.ts";

describe("Settle", () => {
  it("applies only the last value, after the quiet period", () => {
    vi.useFakeTimers();
    const apply = vi.fn();
    const settle = new Settle<number>(apply);
    settle.push(1);
    vi.advanceTimersByTime(100);
    settle.push(2);
    vi.advanceTimersByTime(100);
    settle.push(3);
    vi.advanceTimersByTime(149);
    expect(apply).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(3);
    vi.useRealTimers();
  });

  it("cancel drops a pending value", () => {
    vi.useFakeTimers();
    const apply = vi.fn();
    const settle = new Settle<number>(apply);
    settle.push(1);
    settle.cancel();
    vi.advanceTimersByTime(500);
    expect(apply).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
