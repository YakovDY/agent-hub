/** FB-24: the host `commands` frame and the parsers of the SDK lists. */
import { describe, expect, it } from "vitest";
import {
  CommandsFrame,
  HOST_PROTOCOL_VERSION,
  HostToCoreFrame,
  parseSlashCommands,
  parseTerminalCommands,
} from "../src/protocol/v1.ts";

const T = "2026-12-09T10:00:00.000Z";

describe("FB-24 host frame", () => {
  it("is additive: protocol stays 1 and the frame joins the host-to-core union", () => {
    expect(HOST_PROTOCOL_VERSION).toBe(1);
    const frame = { t: "commands", commands: [{ name: "x" }], terminalOnly: null, at: T };
    expect(CommandsFrame.safeParse(frame).success).toBe(true);
    expect(HostToCoreFrame.safeParse(frame).success).toBe(true);
    expect(HostToCoreFrame.safeParse({ ...frame, commands: "no" }).success).toBe(false);
  });

  it("parses SDK items leniently: drops non-objects and nameless items, cuts long texts", () => {
    const parsed = parseSlashCommands([
      { name: "a", description: "d", argumentHint: "", descriptionEnding: " (user)", extra: 1 },
      { name: "" },
      "text",
      null,
      { name: "b", description: "y".repeat(5000), builtin: true },
    ]);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({ name: "a", description: "d", descriptionEnding: " (user)" });
    expect(parsed[1]?.description).toHaveLength(4096);
    expect(parseSlashCommands("nope")).toEqual([]);
    expect(parseTerminalCommands(["a", 1, ""])).toEqual(["a"]);
    expect(parseTerminalCommands(undefined)).toBeNull();
  });
});
