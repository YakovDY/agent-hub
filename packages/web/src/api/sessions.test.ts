/** `continueSession` (E02 story 4): the command, its body, the launch timeout and refusals. */
import type { Session } from "@agent-hub/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./client.ts";
import { continueSession, setSessionModel } from "./sessions.ts";

const T = "2026-12-01T10:00:00.000Z";
const ID = "11111111-1111-4111-8111-111111111111";

const SESSION: Session = {
  sessionId: ID,
  projectId: "prj_A",
  title: null,
  cwd: "/w/a",
  relativeCwd: "",
  origin: "plugin",
  holder: "host",
  state: "working",
  stateSince: T,
  waitingFor: null,
  activity: { kind: "thinking", since: T, tool: null },
  live: true,
  pid: 1,
  backgroundId: null,
  backgroundState: null,
  startedAt: T,
  lastActivityAt: T,
  endReason: null,
  steer: { message: true, interrupt: true, continue: false, stop: true, reason: null },
  warning: "continued_in_hub",
  attentionCount: 0,
  artifactCount: 0,
  subagentCounts: { running: 0, silent: 0, flagged: 0 },
  alert: null,
  alertAt: null,
};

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

describe("continueSession", () => {
  it("posts sessions.continue with exactly the text, a commandId and a timeout signal", async () => {
    const calls = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: { sessionId: ID, session: SESSION },
    });
    const result = await continueSession("tok", { sessionId: ID, text: "  go on  " });
    expect(result).toEqual({ sessionId: ID, session: SESSION });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/api/v1/commands/sessions.continue");
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body).toMatchObject({ sessionId: ID, text: "  go on  " });
    expect(body.commandId).toMatch(/^cmd_/);
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("turns a refusal into ApiError with the holder", async () => {
    stubFetch(409, {
      commandId: "cmd_x",
      status: "rejected",
      error: { code: "session_live", message: "held", details: { holder: "plugin" } },
    });
    const error = await continueSession("tok", { sessionId: ID, text: "hi" }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 409,
      code: "session_live",
      details: { holder: "plugin" },
    });
  });
});

describe("setSessionModel (FB-72)", () => {
  it("posts sessions.setModel with only the changed axes and null for the default", async () => {
    const calls = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: {
        model: { value: "sonnet", displayName: "Sonnet 5.5" },
        effort: null,
        session: SESSION,
      },
    });
    const result = await setSessionModel("tok", ID, { model: "sonnet", effort: null });
    expect(result.model?.displayName).toBe("Sonnet 5.5");
    expect(calls[0]?.url).toBe("/api/v1/commands/sessions.setModel");
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body).toMatchObject({ sessionId: ID, model: "sonnet", effort: null });
  });

  it("sends the choice of a continue", async () => {
    const calls = stubFetch(200, {
      commandId: "cmd_x",
      status: "accepted",
      result: { sessionId: ID, session: SESSION },
    });
    await continueSession("tok", { sessionId: ID, text: "go", model: "haiku", effort: "low" });
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({
      model: "haiku",
      effort: "low",
    });
  });
});
