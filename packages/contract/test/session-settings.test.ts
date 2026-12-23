/** FB-72 contract additions: the command and the continue fields. */
import { describe, expect, it } from "vitest";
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
});
