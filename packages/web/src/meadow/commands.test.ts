import { beforeEach, describe, expect, it, vi } from "vitest";
import { modePicks } from "../state/mode-picks.ts";

const calls: unknown[][] = [];
vi.mock("../api/sessions.ts", () => ({
  sendMessage: async (...args: unknown[]) => {
    calls.push(["sendMessage", ...args]);
    return {};
  },
  continueSession: async (...args: unknown[]) => {
    calls.push(["continueSession", ...args]);
    return {};
  },
}));
vi.mock("../api/subagents.ts", () => ({
  askSubagentStatus: async (...args: unknown[]) => {
    calls.push(["askSubagentStatus", ...args]);
    return {};
  },
}));

const { createCommands } = await import("./commands.ts");

describe("meadow commands", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("calls only the three existing client functions, with the device token", async () => {
    const commands = createCommands((call) => call("tok"));
    await commands.message("s1", "text");
    await commands.continue("s1", "text");
    await commands.ask("s1", "g1");
    expect(calls).toEqual([
      ["sendMessage", "tok", "s1", "text"],
      ["continueSession", "tok", { sessionId: "s1", text: "text" }],
      ["askSubagentStatus", "tok", "s1", "g1"],
    ]);
  });

  it("continues with the mode the session keeps (FB-110)", async () => {
    const commands = createCommands(
      (call) => call("tok"),
      () => ({ permissionMode: "plan" }),
    );
    modePicks.set("s1", "plan");
    await commands.continue("s1", "text");
    expect(calls).toEqual([
      ["continueSession", "tok", { sessionId: "s1", text: "text", permissionMode: "plan" }],
    ]);
    expect(modePicks.get("s1")).toBeNull();
  });
});
