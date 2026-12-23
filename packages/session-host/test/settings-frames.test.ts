/** FB-72: the host settings frames and the version gate. */
import { describe, expect, it } from "vitest";
import { CoreToHostFrame, HostToCoreFrame, hostTakesSettings } from "../src/protocol/v1.ts";

describe("FB-72 host protocol", () => {
  it("host frames parse and the gate is 0.3.0", () => {
    expect(CoreToHostFrame.safeParse({ t: "set_model", id: "1", model: "haiku" }).success).toBe(
      true,
    );
    expect(CoreToHostFrame.safeParse({ t: "set_effort", id: "1", level: "max" }).success).toBe(
      true,
    );
    expect(CoreToHostFrame.safeParse({ t: "set_effort", id: "1", level: null }).success).toBe(
      false,
    );
    expect(
      HostToCoreFrame.safeParse({
        t: "settings",
        model: "m",
        effort: null,
        at: "2026-12-15T10:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(hostTakesSettings("0.3.0")).toBe(true);
    expect(hostTakesSettings("0.2.9")).toBe(false);
    expect(hostTakesSettings(null)).toBe(false);
  });
});
