/** FB-24: the session commands schemas, the event name. */
import { describe, expect, it } from "vitest";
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
