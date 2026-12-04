import { describe, expect, it } from "vitest";
import { shouldCloseOnRemoval } from "./closeOnRemoval.ts";

const removed = (sessionId: string, reason: string) => ({
  type: "session.removed",
  data: { sessionId, projectId: "p", reason },
});

describe("closing a conversation with its session (FB-16)", () => {
  it("closes for the open session removed by the user or with its project", () => {
    expect(shouldCloseOnRemoval(removed("s1", "user"), "s1")).toBe(true);
    expect(shouldCloseOnRemoval(removed("s1", "project_removed"), "s1")).toBe(true);
  });

  it("stays open for aged_out, another session, other events and malformed data", () => {
    expect(shouldCloseOnRemoval(removed("s1", "aged_out"), "s1")).toBe(false);
    expect(shouldCloseOnRemoval(removed("s2", "user"), "s1")).toBe(false);
    expect(shouldCloseOnRemoval({ type: "session.updated", data: {} }, "s1")).toBe(false);
    expect(shouldCloseOnRemoval({ type: "session.removed", data: { sessionId: "s1" } }, "s1")).toBe(
      false,
    );
  });
});
