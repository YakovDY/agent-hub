/** `askSubagentStatus` (E04 story 3): the command, its body and a refusal with its reason. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./client.ts";
import { askSubagentStatus, markFalseAlarm } from "./subagents.ts";

function stubFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("askSubagentStatus", () => {
  it("posts subagents.askStatus with the session and agent ids and a commandId", async () => {
    const calls = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: { delivery: "host", messageId: "msg_1" },
    });
    expect(await askSubagentStatus("tok", "s1", "a1")).toEqual({
      delivery: "host",
      messageId: "msg_1",
    });
    expect(calls[0]?.url).toBe("/api/v1/commands/subagents.askStatus");
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body).toMatchObject({ sessionId: "s1", agentId: "a1" });
    expect(body.commandId).toMatch(/^cmd_/);
    expect(Object.keys(body).sort()).toEqual(["agentId", "commandId", "sessionId"]);
  });

  it("turns ask_not_possible into an ApiError carrying the reason", async () => {
    stubFetch(422, {
      commandId: "cmd_x",
      status: "rejected",
      error: {
        code: "ask_not_possible",
        message: "no",
        details: { reason: "no_message_channel", steerReason: "terminal_session" },
      },
    });
    const error = await askSubagentStatus("tok", "s1", "a1").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 422,
      code: "ask_not_possible",
      details: { reason: "no_message_channel" },
    });
  });
});

describe("markFalseAlarm", () => {
  const target = {
    sessionId: "s1",
    agentId: "a1",
    episodeId: "epi_01J9Z3K5V7X8Y9Z0A1B2C3D4E1",
    falseAlarm: true,
  };

  it("posts subagents.markFalseAlarm with the episode and the value", async () => {
    const calls = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: { episodeId: target.episodeId, falseAlarm: true },
    });
    expect(await markFalseAlarm("tok", target)).toEqual({
      episodeId: target.episodeId,
      falseAlarm: true,
    });
    expect(calls[0]?.url).toBe("/api/v1/commands/subagents.markFalseAlarm");
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body).toMatchObject(target);
    expect(body.commandId).toMatch(/^cmd_/);
  });

  it("turns episode_not_flagged into an ApiError", async () => {
    stubFetch(409, {
      commandId: "cmd_x",
      status: "rejected",
      error: { code: "episode_not_flagged", message: "no" },
    });
    const error = await markFalseAlarm("tok", target).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: "episode_not_flagged" });
  });
});
