/**
 * `GET /api/v1/sessions/{id}/conversation/outline` (FB-17): the user's messages, or the text
 * matches, over the whole transcript; never tool, subagent or injected text. The SDK is a fake.
 */
import {
  CONVERSATION_OUTLINE_LIMITS,
  ConversationOutline,
  ErrorEnvelope,
  ProjectsRegisterAccepted,
} from "@agent-hub/contract";
import type { AgentRow } from "@agent-hub/provider-claude/agents-poller/row";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { type DeviceClient, newCommandId } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";
import { assistantMessage, userMessage } from "../support/transcript.ts";

const LIVE = "11111111-1111-4111-8111-111111111111";

describe("conversation outline route", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let root: string;

  beforeEach(async () => {
    sandbox = createSandbox("api-conversation-outline");
    api = await createTestApi({ homeDir: sandbox.dir("home"), fakeClock: true });
    client = await pairedDevice(api);
    root = sandbox.dir("home/proj-a");
    const registered = await client.command("projects.register", {
      commandId: newCommandId(),
      path: root,
    });
    ProjectsRegisterAccepted.parse(registered.body);
    const at = { wall: api.clock.now, mono: api.clock.now };
    api.apply({
      kind: "poll",
      rows: [
        {
          cwd: root,
          kind: "interactive",
          startedAt: api.clock.now - 60_000,
          pid: 100,
          status: "idle",
          sessionId: LIVE,
        },
      ] as AgentRow[],
      startedAt: at,
      endedAt: at,
    });
    api.clock.now += 2000;
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  const text = (value: string) => [{ type: "text", text: value }];

  function outline(query = "", token: string | undefined = client.token ?? undefined) {
    return client.http({
      method: "GET",
      url: `/api/v1/sessions/${LIVE}/conversation/outline${query}`,
      ...(token === undefined ? {} : { token }),
    });
  }

  it("lists and finds a typed command as the person wrote it (FB-132)", async () => {
    api.conversationSdk.set(LIVE, [
      userMessage(
        LIVE,
        "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>Check the login form</command-args>",
      ),
      assistantMessage(LIVE, text("an answer")),
    ]);
    expect((await outline()).body.entries).toMatchObject([
      { kind: "user_text", text: "/review Check the login form" },
    ]);
    expect((await outline("?q=login")).body.entries).toHaveLength(1);
    expect((await outline("?q=command-args")).body.entries).toEqual([]);
  });

  it("lists the user's messages in order, first line only, without injected text", async () => {
    api.conversationSdk.set(LIVE, [
      userMessage(LIVE, "first question\nsecond line"),
      assistantMessage(LIVE, text("an answer")),
      userMessage(LIVE, "<task-notification>done</task-notification>"),
      userMessage(LIVE, "<system-reminder>x</system-reminder>"),
      userMessage(LIVE, "<local-command-stdout>y</local-command-stdout>"),
      userMessage(LIVE, "from a subagent", { parent_tool_use_id: "toolu_1" }),
      userMessage(LIVE, "x".repeat(400)),
    ]);
    const response = await outline();
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const parsed = ConversationOutline.parse(response.body);
    expect(parsed.more).toBe(false);
    expect(parsed.entries.map((e) => e.text)).toEqual([
      "first question",
      `${"x".repeat(CONVERSATION_OUTLINE_LIMITS.textChars - 1)}…`,
    ]);
    expect(parsed.entries.every((e) => e.kind === "user_text")).toBe(true);
  });

  it("searches only user and assistant text, newest first, case-insensitive, with snippets", async () => {
    api.conversationSdk.set(LIVE, [
      userMessage(LIVE, "Please look at the NEEDLE here"),
      assistantMessage(LIVE, [
        { type: "text", text: "found a needle" },
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "grep needletool" } },
      ]),
      userMessage(LIVE, [
        { type: "tool_result", tool_use_id: "t1", content: "needleresult" },
      ] as never),
      userMessage(LIVE, "<task-notification>needlenotice</task-notification>"),
      assistantMessage(LIVE, text("needlesub"), { parent_tool_use_id: "toolu_2" }),
    ]);
    const parsed = ConversationOutline.parse((await outline("?q=%20NeEdLe%20")).body);
    expect(parsed.entries.map((e) => [e.kind, e.text])).toEqual([
      ["assistant_text", "found a needle"],
      ["user_text", "Please look at the NEEDLE here"],
    ]);
    for (const hidden of ["needletool", "needleresult", "needlenotice", "needlesub"]) {
      expect((await outline(`?q=${hidden}`)).body).toMatchObject({ entries: [], more: false });
    }
  });

  it("counts a typed tag and leaves out compaction summaries and attachment placeholders", async () => {
    api.conversationSdk.set(LIVE, [
      userMessage(LIVE, "<my-widget> is broken"),
      userMessage(
        LIVE,
        "This session is being continued from a previous conversation that ran out",
      ),
      userMessage(LIVE, "[image]"),
      userMessage(LIVE, "<command-name>/clear</command-name>"),
      userMessage(LIVE, "<bash-stdout>out</bash-stdout>"),
    ]);
    const parsed = ConversationOutline.parse((await outline()).body);
    expect(parsed.entries.map((e) => e.text)).toEqual(["<my-widget> is broken", "/clear"]);
    expect((await outline("?q=image")).body).toMatchObject({ entries: [] });
    expect((await outline("?q=continued")).body).toMatchObject({ entries: [] });
  });

  it("keeps a snippet within 160 characters, ellipses included, cut at a code point", async () => {
    const text = `${"😀".repeat(200)} needle ${"😀".repeat(200)}`;
    api.conversationSdk.set(LIVE, [userMessage(LIVE, text)]);
    const [entry] = ConversationOutline.parse((await outline("?q=needle")).body).entries;
    const chars = Array.from(entry?.text ?? "");
    expect(chars.length).toBeLessThanOrEqual(CONVERSATION_OUTLINE_LIMITS.textChars);
    expect(entry?.text).toContain("needle");
    expect(entry?.text.startsWith("…") && entry.text.endsWith("…")).toBe(true);
    expect(entry?.text).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });

  it("finds matches among the oldest of 600 items and caps at 200 with more", async () => {
    const messages = [];
    for (let i = 0; i < 600; i += 1) {
      messages.push(userMessage(LIVE, i < 100 ? `old match ${i}` : `filler ${i}`));
    }
    api.conversationSdk.set(LIVE, messages);
    const parsed = ConversationOutline.parse((await outline("?q=old%20match")).body);
    expect(parsed.entries).toHaveLength(100);
    expect(parsed.entries[0]?.itemId).toBe(`${messages[99]?.uuid}:0`);
    const capped = ConversationOutline.parse((await outline("?q=ill")).body);
    expect(capped.entries).toHaveLength(CONVERSATION_OUTLINE_LIMITS.matchEntries);
    expect(capped.more).toBe(true);
  });

  it("refuses a short or long q and unknown sessions, and needs a token", async () => {
    api.conversationSdk.set(LIVE, [userMessage(LIVE, "hi there")]);
    for (const query of ["?q=a", "?q=%20a%20", "?q=", `?q=${"a".repeat(201)}`]) {
      const result = await outline(query);
      expect(result.status).toBe(400);
      expect(ErrorEnvelope.parse(result.body).error.code).toBe("bad_request");
    }
    expect((await outline("", "forged")).status).toBe(401);
    const unknown = await client.http({
      method: "GET",
      url: "/api/v1/sessions/nope/conversation/outline",
      token: client.token ?? "",
    });
    expect(unknown.status).toBe(404);
  });
});
