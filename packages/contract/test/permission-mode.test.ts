/** FB-110 contract additions: the command, the session's mode and the change item. */
import { describe, expect, it } from "vitest";
import { ConversationItem, Session, SessionsSetPermissionMode } from "../src/index.ts";

describe("FB-110 contract", () => {
  it("sessions.setPermissionMode takes the launch modes only", () => {
    const base = { commandId: "cmd_01HZZZZZZZZZZZZZZZZZZZZZZZ", sessionId: "s" };
    expect(SessionsSetPermissionMode.safeParse({ ...base, mode: "plan" }).success).toBe(true);
    expect(SessionsSetPermissionMode.safeParse(base).success).toBe(false);
    expect(SessionsSetPermissionMode.safeParse({ ...base, mode: "dontAsk" }).success).toBe(false);
  });

  it("a session's mode is an optional open string", () => {
    const mode = Session.shape.permissionMode;
    expect(mode.safeParse(undefined).success).toBe(true);
    expect(mode.safeParse(null).success).toBe(true);
    expect(mode.safeParse("dontAsk").success).toBe(true);
  });

  it("a mode switch is a setting_change item without a setting", () => {
    const item = {
      itemId: "setting:1:0",
      kind: "setting_change",
      at: "2026-12-23T10:00:00.000Z",
      agentId: null,
      parentToolUseId: null,
      cut: false,
      permissionChange: { from: null, to: "plan", source: "hub" },
    };
    expect(ConversationItem.parse(item).permissionChange?.to).toBe("plan");
  });
});
