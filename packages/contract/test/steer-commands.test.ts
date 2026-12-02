/** E02 story 2 schemas: the four steer commands, `steer`/`warning` on `Session`, holder `host`. */
import { describe, expect, it } from "vitest";
import {
  CommandNames,
  ErrorCodes,
  Holder,
  SessionsInterrupt,
  SessionsLaunch,
  SessionsSendMessage,
  SessionsStop,
  SteerCapabilities,
  v1Schemas,
} from "../src/index.ts";

const ID = "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";

describe("steer command schemas", () => {
  it("names the four commands and their error codes", () => {
    expect([
      CommandNames.sessionsLaunch,
      CommandNames.sessionsSendMessage,
      CommandNames.sessionsInterrupt,
      CommandNames.sessionsStop,
    ]).toEqual(["sessions.launch", "sessions.sendMessage", "sessions.interrupt", "sessions.stop"]);
    for (const code of [
      "session_not_live",
      "session_not_working",
      "channel_busy",
      "channel_failed",
      "unsupported",
      "launch_failed",
      "host_limit_reached",
      "not_hub_held",
    ]) {
      expect(Object.values(ErrorCodes)).toContain(code);
    }
  });

  it("validates launch, message, interrupt and stop bodies", () => {
    expect(SessionsLaunch.safeParse({ commandId: ID, projectId: "p", prompt: "go" }).success).toBe(
      true,
    );
    expect(SessionsLaunch.safeParse({ commandId: ID, projectId: "p", prompt: "" }).success).toBe(
      false,
    );
    expect(
      SessionsLaunch.safeParse({
        commandId: ID,
        projectId: "p",
        prompt: "go",
        permissionMode: "yolo",
      }).success,
    ).toBe(false);
    expect(
      SessionsLaunch.safeParse({ commandId: ID, projectId: "p", prompt: "x".repeat(100_001) })
        .success,
    ).toBe(false);
    expect(
      SessionsSendMessage.safeParse({ commandId: ID, sessionId: "s", text: "hi" }).success,
    ).toBe(true);
    expect(SessionsInterrupt.safeParse({ commandId: ID, sessionId: "s" }).success).toBe(true);
    expect(
      SessionsStop.safeParse({ commandId: ID, sessionId: "s", interrupt: false }).success,
    ).toBe(true);
  });

  it("adds holder host and the steer capabilities, all registered for schema/v1.json", () => {
    expect(Holder.options).toContain("host");
    expect(
      SteerCapabilities.parse({
        message: true,
        interrupt: false,
        continue: false,
        stop: true,
        reason: null,
      }),
    ).toBeTruthy();
    for (const name of [
      "SteerCapabilities",
      "PermissionMode",
      "SendResult",
      "SessionsLaunch",
      "SessionsStopAccepted",
    ]) {
      expect(name in v1Schemas).toBe(true);
    }
  });
});
