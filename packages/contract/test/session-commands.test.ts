/** FB-24: the session commands schemas, the event name and the host `commands` frame. */
import { describe, expect, it } from "vitest";
import {
  CommandsFrame,
  HOST_PROTOCOL_VERSION,
  HostToCoreFrame,
  parseSlashCommands,
  parseTerminalCommands,
} from "../src/host/v1.ts";
import {
  EventTypes,
  SessionCommand,
  SessionCommands,
  SessionCommandsChangedEventData,
  v1Schemas,
} from "../src/index.ts";

const T = "2026-12-09T10:00:00.000Z";

describe("FB-24 API schemas", () => {
  it("validates a command, a list and the change event", () => {
    expect(
      SessionCommand.safeParse({
        name: "synthetic-skill",
        description: "x",
        kind: "project",
        argumentHint: "<a>",
        terminalOnly: false,
      }).success,
    ).toBe(true);
    expect(SessionCommand.safeParse({ name: "x", description: "", kind: "weird" }).success).toBe(
      false,
    );
    expect(
      SessionCommands.safeParse({ source: "none", fetchedAt: null, commands: [] }).success,
    ).toBe(true);
    expect(SessionCommands.safeParse({ source: "other", fetchedAt: T, commands: [] }).success).toBe(
      false,
    );
    expect(
      SessionCommandsChangedEventData.safeParse({ sessionId: "s", fetchedAt: T }).success,
    ).toBe(true);
    expect(EventTypes.sessionCommandsChanged).toBe("session.commands.changed");
    expect(v1Schemas).toHaveProperty("SessionCommands");
  });
});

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
