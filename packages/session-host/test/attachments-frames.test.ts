/** FB-62 S2: the host protocol additions for uploads. */
import { describe, expect, it } from "vitest";
import {
  HOST_UPLOADS_MIN_VERSION,
  HostSpec,
  hostTakesUploads,
  MessageFrame,
  SetAdditionalDirectoriesFrame,
} from "../src/protocol/v1.ts";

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
