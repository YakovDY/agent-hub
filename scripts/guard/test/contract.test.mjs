import { describe, expect, it } from "vitest";
import { Session } from "../../../packages/contract/src/index.ts";
import { sessionRow } from "./support/rows.mjs";

describe("fake hub fixtures", () => {
  it("every row the fake hub serves is a valid contract Session", () => {
    for (const state of ["working", "waiting", "idle", "asleep", "ended"]) {
      expect(() => Session.parse(sessionRow("s", { state }))).not.toThrow();
    }
    const busy = sessionRow("s", {
      activity: { kind: "waiting_background", since: new Date().toISOString(), tool: null },
      backgroundTasks: [
        {
          id: "b1",
          kind: "shell",
          description: "tests",
          since: new Date().toISOString(),
          wakeAt: null,
        },
      ],
      subagentCounts: { running: 2, silent: 0, flagged: 0 },
    });
    expect(() => Session.parse(busy)).not.toThrow();
  });
});
