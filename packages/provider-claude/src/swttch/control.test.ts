/**
 * The control-route send path (E02 story 5, criteria 1, 2, 3, 6): the exact bytes, header and
 * method of `send_message` and `interrupt`, and the mapping of route answers to outcomes.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answerToolVersionOk } from "../attention/route-pin.ts";
import type { FetchFn } from "./capabilities.ts";
import { backendVersionOf, CONTROL_TIMEOUT_MS, callControl, controlBody } from "./control.ts";

const S1 = "11111111-1111-4111-8111-111111111111";
const TOKEN = "tok-SECRET-0123456789";
const UUID = "0b7c4f0e-5d1a-4c3b-9e2f-8a6d4c2b1e0f";
const target = { port: 51234, token: TOKEN, sessionId: S1 };

function fixture(name: string): string {
  return readFileSync(
    new URL(`../../../core/fixtures/swttch-0.39.1/${name}`, import.meta.url),
    "utf8",
  );
}

function recorder(reply: () => Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url, init });
    return reply();
  };
  return { calls, fetchFn };
}

describe("swttch control route", () => {
  it("builds the send_message and interrupt bodies byte for byte, text untouched", () => {
    const text = 'Привіт 👋 — line one\nline "two" \\ <b>three</b>';
    expect(controlBody(S1, { action: "send_message", text, messageUuid: UUID })).toBe(
      `{"sessionId":"${S1}","action":"send_message","text":${JSON.stringify(text)},"messageUuid":"${UUID}"}`,
    );
    expect(
      JSON.parse(controlBody(S1, { action: "send_message", text, messageUuid: UUID })).text,
    ).toBe(text);
    expect(controlBody(S1, { action: "interrupt" })).toBe(
      `{"sessionId":"${S1}","action":"interrupt"}`,
    );
  });

  it("builds the answer_tool bodies byte for byte, in key order (story 3.4)", () => {
    const updatedInput = { command: 'touch "x"', answers: { "Q?": "Blue" } };
    expect(
      controlBody(S1, {
        action: "answer_tool",
        toolUseId: "toolu_1",
        approved: true,
        updatedInput,
      }),
    ).toBe(
      `{"sessionId":"${S1}","action":"answer_tool","toolUseId":"toolu_1","approved":true,"updatedInput":${JSON.stringify(updatedInput)}}`,
    );
    expect(
      controlBody(S1, {
        action: "answer_tool",
        toolUseId: "toolu_1",
        approved: false,
        reason: "Nope \u{1F44B}",
      }),
    ).toBe(
      `{"sessionId":"${S1}","action":"answer_tool","toolUseId":"toolu_1","approved":false,"reason":"Nope \u{1F44B}"}`,
    );
  });

  it("builds the activity and release bodies byte for byte; release never interrupts (FB-7)", () => {
    expect(controlBody(S1, { action: "activity" })).toBe(
      `{"sessionId":"${S1}","action":"activity"}`,
    );
    expect(controlBody(S1, { action: "release", interrupt: false })).toBe(
      `{"sessionId":"${S1}","action":"release","interrupt":false}`,
    );
  });

  it("activity returns the reply's activity; release and others return nothing but ok", async () => {
    const reply = (body: string) => async () => new Response(body, { status: 200 });
    expect(
      await callControl(reply(fixture("activity.json")), target, { action: "activity" }),
    ).toEqual({ ok: true, activity: "idle" });
    expect(
      await callControl(reply(JSON.stringify({ ok: true, activity: "running" })), target, {
        action: "activity",
      }),
    ).toEqual({ ok: true, activity: "running" });
    expect(await callControl(reply("not json"), target, { action: "activity" })).toEqual({
      ok: true,
      activity: null,
    });
    expect(
      await callControl(reply(fixture("activity.json")), target, {
        action: "release",
        interrupt: false,
      }),
    ).toEqual({ ok: true });
  });

  it("reads the backend version from the entry's path and pins 0.39.x", () => {
    const path = (v: string) =>
      `/Users/u/Library/x/plugins/claude-code-gui/${v}/backend/backend.mjs`;
    expect(backendVersionOf(path("0.39.2"))).toBe("0.39.2");
    expect(backendVersionOf(path("0.39.1"))).toBe("0.39.1");
    expect(backendVersionOf(path("0.40.0"))).toBe("0.40.0");
    expect(backendVersionOf("<argv1>")).toBeNull();
    expect(backendVersionOf(undefined)).toBeNull();
    expect(answerToolVersionOk("0.39.2")).toBe(true);
    expect(answerToolVersionOk("0.39.1")).toBe(true);
    expect(answerToolVersionOk("0.40.0")).toBe(false);
    expect(answerToolVersionOk("1.39.2")).toBe(false);
    expect(answerToolVersionOk(null)).toBe(false);
  });

  it("posts to the route with the token header, no redirects and a 5 s timeout", async () => {
    const { calls, fetchFn } = recorder(async () => new Response(fixture("send-message.json")));
    const result = await callControl(fetchFn, target, {
      action: "send_message",
      text: "hi",
      messageUuid: UUID,
    });
    expect(result).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe("http://127.0.0.1:51234/internal/session-control");
    expect(call?.init.method).toBe("POST");
    expect(call?.init.redirect).toBe("error");
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(call?.init.headers);
    expect(headers.get("x-ccg-token")).toBe(TOKEN);
    expect(headers.get("content-type")).toBe("application/json");
    expect(call?.init.body).toBe(
      controlBody(S1, { action: "send_message", text: "hi", messageUuid: UUID }),
    );
    expect(CONTROL_TIMEOUT_MS).toBe(5000);
  });

  it("maps 2xx to accepted whatever the body, 409 busy, 404 not holding, others status", async () => {
    const answer = async (status: number, body = "{}") =>
      callControl(async () => new Response(body, { status }), target, { action: "interrupt" });
    expect(await answer(200, fixture("send-message.json"))).toEqual({ ok: true });
    expect(await answer(202, "not json")).toEqual({ ok: true });
    expect(await answer(409)).toEqual({ ok: false, kind: "busy", status: 409 });
    expect(await answer(404)).toEqual({ ok: false, kind: "not_holding", status: 404 });
    expect(await answer(500)).toEqual({ ok: false, kind: "status", status: 500 });
    expect(await answer(403)).toEqual({ ok: false, kind: "status", status: 403 });
  });

  it("a refused connection is refused, an unanswered one a timeout", async () => {
    expect(
      await callControl(
        async () => {
          throw new TypeError("fetch failed");
        },
        target,
        { action: "interrupt" },
      ),
    ).toEqual({ ok: false, kind: "refused" });
    expect(
      await callControl(
        (_url, init) =>
          new Promise((_resolve, reject) =>
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
          ),
        target,
        { action: "interrupt" },
        20,
      ),
    ).toEqual({ ok: false, kind: "timeout" });
  });

  it("the recorded activity reply says idle right after a send (spike d): nothing reads it", () => {
    expect(JSON.parse(fixture("activity.json"))).toEqual({
      ok: true,
      activity: "idle",
      turnStartedAt: null,
      inputMode: "auto",
    });
    expect(JSON.parse(fixture("send-message.json"))).toEqual({ ok: true });
  });
});
