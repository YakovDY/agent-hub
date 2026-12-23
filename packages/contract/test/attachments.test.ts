/** FB-62 S2: upload ids on the sending commands. */
import { describe, expect, it } from "vitest";
import { SessionsContinue, SessionsLaunch, SessionsSendMessage } from "../src/index.ts";

const ID = "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const UPL = "upl_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";

describe("attachments on the sending commands", () => {
  it("accept upload ids and allow empty text only with them", () => {
    expect(
      SessionsSendMessage.safeParse({ commandId: ID, sessionId: "s", text: "hi" }).success,
    ).toBe(true);
    const only = { commandId: ID, sessionId: "s", text: "", attachments: [UPL] };
    expect(SessionsSendMessage.safeParse(only).success).toBe(true);
    expect(SessionsSendMessage.safeParse({ ...only, attachments: [] }).success).toBe(false);
    expect(SessionsSendMessage.safeParse({ commandId: ID, sessionId: "s", text: "" }).success).toBe(
      false,
    );
    expect(
      SessionsLaunch.safeParse({ commandId: ID, projectId: "p", prompt: "", attachments: [UPL] })
        .success,
    ).toBe(true);
    expect(SessionsLaunch.safeParse({ commandId: ID, projectId: "p", prompt: "" }).success).toBe(
      false,
    );
    expect(
      SessionsContinue.safeParse({ commandId: ID, sessionId: "s", text: "", attachments: [UPL] })
        .success,
    ).toBe(true);
  });

  it("refuses a malformed id and more than ten", () => {
    const base = { commandId: ID, sessionId: "s", text: "x" };
    expect(SessionsSendMessage.safeParse({ ...base, attachments: ["/etc/passwd"] }).success).toBe(
      false,
    );
    expect(
      SessionsSendMessage.safeParse({ ...base, attachments: Array.from({ length: 11 }, () => UPL) })
        .success,
    ).toBe(false);
  });
});
