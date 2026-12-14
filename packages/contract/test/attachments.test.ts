/** FB-62 S2: upload ids on the sending commands and the host protocol additions. */
import { describe, expect, it } from "vitest";
import {
  HOST_UPLOADS_MIN_VERSION,
  HostSpec,
  hostTakesUploads,
  MessageFrame,
  SetAdditionalDirectoriesFrame,
} from "../src/host/v1.ts";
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

describe("host protocol additions", () => {
  it("compares the host version", () => {
    expect(HOST_UPLOADS_MIN_VERSION).toBe("0.2.0");
    expect(hostTakesUploads("0.2.0")).toBe(true);
    expect(hostTakesUploads("0.10.1")).toBe(true);
    expect(hostTakesUploads("1.0.0")).toBe(true);
    expect(hostTakesUploads("0.1.0")).toBe(false);
    expect(hostTakesUploads("0.1.99")).toBe(false);
    expect(hostTakesUploads("fake")).toBe(false);
    expect(hostTakesUploads(null)).toBe(false);
  });

  it("parses images, additionalDirectories and the new command; old frames still parse", () => {
    expect(MessageFrame.parse({ t: "message", id: "1", text: "x", msgId: "m" })).not.toHaveProperty(
      "images",
    );
    expect(
      MessageFrame.parse({
        t: "message",
        id: "1",
        text: "x",
        msgId: "m",
        images: [{ path: "/a/b.png", mediaType: "image/png" }],
      }).images,
    ).toHaveLength(1);
    expect(
      SetAdditionalDirectoriesFrame.safeParse({
        t: "set_additional_directories",
        id: "1",
        directories: [],
      }).success,
    ).toBe(false);
    expect(
      HostSpec.safeParse({
        v: 1,
        sessionId: "s",
        mode: "launch",
        projectRoot: "/p",
        cwd: "/p",
        claudeBin: "claude",
        hostsDir: "/h",
        tokenPath: "/t",
        idleStopMin: 0,
        logDir: "/l",
        additionalDirectories: ["/u/s"],
      }).success,
    ).toBe(true);
  });
});
