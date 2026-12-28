import { describe, expect, it } from "vitest";
import { outcomeOf } from "./steer-commands.ts";

const COMMAND = "cmd_01ARZ3NDEKTSV4RRFFQ69G5FAV";

describe("outcomeOf (FB-120)", () => {
  it("answers with the agent's own id of the message when the plugin gave one", () => {
    const outcome = outcomeOf(COMMAND, {
      ok: true,
      delivery: "host",
      messageId: "msg_1",
      agentMessageId: "uuid-1",
    });
    expect(outcome).toMatchObject({ body: { result: { agentMessageId: "uuid-1" } } });
  });

  it("has no such field when the plugin gave none", () => {
    const outcome = outcomeOf(COMMAND, { ok: true, delivery: "plugin", messageId: "msg_1" });
    expect(JSON.stringify(outcome)).not.toContain("agentMessageId");
  });
});
