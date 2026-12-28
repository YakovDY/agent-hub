import { describe, expect, it } from "vitest";
import { HubConfigure } from "./commands.ts";
import { Machine } from "./machines.ts";

describe("FB-126 contract", () => {
  it("trims the name, allows an empty one and refuses control characters", () => {
    const parse = (deviceName: string) =>
      HubConfigure.safeParse({ commandId: "cmd_01J00000000000000000000000", deviceName });
    expect(parse("  Study ").data?.deviceName).toBe("Study");
    expect(parse("").success).toBe(true);
    expect(parse("a\u0007b").success).toBe(false);
    expect(parse("a".repeat(65)).success).toBe(false);
  });

  it("keeps the computer's own name out of a machine", () => {
    expect(Object.keys(Machine.shape)).not.toContain("deviceName");
  });
});
