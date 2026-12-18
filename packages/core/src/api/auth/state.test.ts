/** FB-49 P8: `SocketRegistry.onCountChange` fires after every add, remove and closeDevice. */
import { describe, expect, it } from "vitest";
import { SocketRegistry } from "./state.ts";

describe("SocketRegistry.onCountChange", () => {
  it("reports the new count and stops after unsubscribe", () => {
    const registry = new SocketRegistry();
    const counts: number[] = [];
    const off = registry.onCountChange((count) => counts.push(count));
    const a = { deviceId: "d1", close() {} };
    const b = { deviceId: "d1", close() {} };
    const c = { deviceId: "d2", close() {} };
    registry.add(a);
    registry.add(b);
    registry.add(c);
    registry.remove(a);
    registry.closeDevice("d1", 1000, "x");
    expect(counts).toEqual([1, 2, 3, 2, 1]);
    off();
    registry.remove(c);
    expect(counts).toHaveLength(5);
  });
});
