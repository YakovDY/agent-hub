/** FB-26: `sessions.markSeen` and `Session.unseenTurnEndAt` (additive). */
import { describe, expect, it } from "vitest";
import {
  CommandNames,
  Session,
  SessionsMarkSeen,
  SessionsMarkSeenAccepted,
  v1Schemas,
} from "../src/index.ts";

const ID = "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
const T = "2026-12-01T10:00:00.000Z";

describe("FB-26 schemas", () => {
  it("names the command and validates its body and answer", () => {
    expect(CommandNames.sessionsMarkSeen).toBe("sessions.markSeen");
    expect(
      SessionsMarkSeen.safeParse({ commandId: ID, sessionId: "s1", turnEndAt: T }).success,
    ).toBe(true);
    expect(
      SessionsMarkSeen.safeParse({ commandId: ID, sessionId: "s1", turnEndAt: "yesterday" })
        .success,
    ).toBe(false);
    expect(SessionsMarkSeen.safeParse({ commandId: ID, sessionId: "s1" }).success).toBe(false);
    expect(
      SessionsMarkSeenAccepted.safeParse({ commandId: ID, status: "accepted", result: {} }).success,
    ).toBe(true);
    expect(v1Schemas).toHaveProperty("SessionsMarkSeen");
  });

  it("Session.unseenTurnEndAt is a time, null, or absent (an older core)", () => {
    const shape = Session.shape.unseenTurnEndAt;
    expect(shape.safeParse(T).success).toBe(true);
    expect(shape.safeParse(null).success).toBe(true);
    expect(shape.safeParse(undefined).success).toBe(true);
    expect(shape.safeParse("soon").success).toBe(false);
  });
});
