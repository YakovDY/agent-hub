/** FB-72 contract additions: the command, the continue fields, host frames and the version gate. */
import { describe, expect, it } from "vitest";
import { CoreToHostFrame, HostToCoreFrame, hostTakesSettings } from "../src/host/v1.ts";
import { SessionsContinue, SessionsSetModel } from "../src/index.ts";

describe("FB-72 contract", () => {
  it("sessions.setModel needs a model or an effort; null means the default", () => {
    const base = { commandId: "cmd_01HZZZZZZZZZZZZZZZZZZZZZZZ", sessionId: "s" };
    expect(SessionsSetModel.safeParse(base).success).toBe(false);
    expect(SessionsSetModel.safeParse({ ...base, model: null }).success).toBe(true);
    expect(SessionsSetModel.safeParse({ ...base, effort: "low" }).success).toBe(true);
    expect(SessionsSetModel.safeParse({ ...base, effort: "huge" }).success).toBe(false);
  });
  it("sessions.continue takes model and effort", () => {
    const body = { commandId: "cmd_01HZZZZZZZZZZZZZZZZZZZZZZZ", sessionId: "s", text: "go" };
    expect(SessionsContinue.safeParse({ ...body, model: "sonnet", effort: "medium" }).success).toBe(
      true,
    );
  });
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
