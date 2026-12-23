/** Answer routing for `channel: host` (AD-54): the frame built, and acks mapped to outcomes. */
import { DEFAULT_DENY_MESSAGE } from "@agent-hub/contract";
import type { AckFrame } from "@agent-hub/session-host/protocol";
import { describe, expect, it } from "vitest";
import type { CommandResult, HostCommand } from "../host-link/link.ts";
import type { ControlRequest } from "../swttch/control.ts";
import type { PluginSendResult, PluginSendTarget } from "../swttch/registry.ts";
import { ApprovalResponder, hookDecisionBody, type RoutedRequest } from "./approval-responder.ts";

const REQUEST: RoutedRequest = {
  sessionId: "s1",
  channel: "host",
  hostRequestId: "req_1",
  input: { command: "touch x" },
};

function ack(ok: boolean, code: AckFrame["code"] = null): CommandResult {
  return { kind: "ack", ack: { t: "ack", id: "hc_1", ok, code, detail: null } };
}

function responderWith(result: CommandResult) {
  const sent: Array<{ frame: HostCommand; timeoutMs: number | undefined }> = [];
  const responder = new ApprovalResponder({
    link: (sessionId) =>
      sessionId === "s1"
        ? {
            command: async (frame: HostCommand, timeoutMs?: number) => {
              sent.push({ frame, timeoutMs });
              return result;
            },
          }
        : undefined,
    timeoutMs: 5000,
  });
  return { responder, sent };
}

describe("ApprovalResponder (channel host)", () => {
  it("allow sends the request's own input and the one chosen suggestion", async () => {
    const { responder, sent } = responderWith(ack(true));
    const suggestion = { type: "setMode", mode: "acceptEdits", destination: "session" };
    expect(
      await responder.answer(REQUEST, { behavior: "allow", message: "ignored", suggestion }),
    ).toEqual({ kind: "ok" });
    expect(sent).toEqual([
      {
        frame: {
          t: "permission.answer",
          requestId: "req_1",
          behavior: "allow",
          updatedInput: { command: "touch x" },
          updatedPermissions: [suggestion],
          message: null,
          interrupt: false,
        },
        timeoutMs: 5000,
      },
    ]);
    expect(sent[0]?.frame).toHaveProperty("updatedInput", REQUEST.input);
  });

  it("allow without a suggestion sends no updatedPermissions; deny sends the message or the default", async () => {
    const { responder, sent } = responderWith(ack(true));
    await responder.answer(REQUEST, { behavior: "allow", message: null, suggestion: null });
    expect(sent[0]?.frame).not.toHaveProperty("updatedPermissions");
    await responder.answer(REQUEST, { behavior: "deny", message: "use tmp", suggestion: null });
    await responder.answer(REQUEST, { behavior: "deny", message: null, suggestion: null });
    expect(sent.slice(1).map(({ frame }) => frame)).toEqual([
      {
        t: "permission.answer",
        requestId: "req_1",
        behavior: "deny",
        updatedInput: null,
        message: "use tmp",
        interrupt: false,
      },
      {
        t: "permission.answer",
        requestId: "req_1",
        behavior: "deny",
        updatedInput: null,
        message: "Denied in agent-hub",
        interrupt: false,
      },
    ]);
  });

  it("maps acks and failures to outcomes", async () => {
    const answer = { behavior: "allow" as const, message: null, suggestion: null };
    expect(
      await responderWith(ack(false, "no_such_request")).responder.answer(REQUEST, answer),
    ).toEqual({
      kind: "gone",
      code: "no_such_request",
    });
    expect(
      await responderWith(ack(false, "already_closed")).responder.answer(REQUEST, answer),
    ).toEqual({
      kind: "gone",
      code: "already_closed",
    });
    expect(await responderWith(ack(false, "sdk_error")).responder.answer(REQUEST, answer)).toEqual({
      kind: "failed",
      why: "sdk_error",
    });
    expect(
      await responderWith({ kind: "failed", why: "timeout" }).responder.answer(REQUEST, answer),
    ).toEqual({ kind: "failed", why: "timeout" });
    const { responder } = responderWith(ack(true));
    expect(await responder.answer({ ...REQUEST, sessionId: "gone" }, answer)).toEqual({
      kind: "failed",
      why: "no_link",
    });
    expect(await responder.answer({ ...REQUEST, channel: "none" }, answer)).toEqual({
      kind: "failed",
      why: "no_channel",
    });
  });
});

describe("ApprovalResponder (channel hook)", () => {
  const INPUT = { command: "touch x" };
  const suggestion = { type: "setMode", mode: "acceptEdits", destination: "session" };

  function hookResponder(open: boolean) {
    const written: Array<{ id: string; body: string }> = [];
    const responder = new ApprovalResponder({
      link: () => undefined,
      timeoutMs: 5000,
      held: {
        decide: (id, body) => {
          if (!open) return false;
          written.push({ id, body });
          return true;
        },
      },
    });
    return { responder, written };
  }

  const request: RoutedRequest = {
    sessionId: "s1",
    channel: "hook",
    hostRequestId: null,
    holdId: "hold_1",
    input: INPUT,
  };

  it("allow writes the contract's decision body without updatedInput (FB-111)", async () => {
    const { responder, written } = hookResponder(true);
    expect(
      await responder.answer(request, { behavior: "allow", message: "ignored", suggestion: null }),
    ).toEqual({ kind: "ok" });
    expect(written).toHaveLength(1);
    expect(written[0]?.id).toBe("hold_1");
    // An unchanged `updatedInput` is checked again by Claude Code; under an `ask` rule or auto
    // mode's own ask the call was then denied (spikes/fb111-probe).
    expect(JSON.parse(written[0]?.body as string)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow" },
      },
    });
  });

  it("a question's answered input is sent as updatedInput", async () => {
    const { responder, written } = hookResponder(true);
    const answered = { ...INPUT, answers: { "Which colour?": "Blue" } };
    await responder.answer(
      { ...request, input: answered, edited: true },
      { behavior: "allow", message: null, suggestion: null },
    );
    expect(JSON.parse(written[0]?.body as string).hookSpecificOutput.decision).toEqual({
      behavior: "allow",
      updatedInput: answered,
    });
  });

  it("allow with a suggestion sends exactly that object as updatedPermissions", async () => {
    const { responder, written } = hookResponder(true);
    await responder.answer(request, { behavior: "allow", message: null, suggestion });
    expect(JSON.parse(written[0]?.body as string).hookSpecificOutput.decision).toEqual({
      behavior: "allow",
      updatedPermissions: [suggestion],
    });
  });

  it("deny sends the message, or the default", async () => {
    const { responder, written } = hookResponder(true);
    await responder.answer(request, { behavior: "deny", message: "use tmp", suggestion: null });
    await responder.answer(request, { behavior: "deny", message: null, suggestion: null });
    const decisions = written.map((w) => JSON.parse(w.body).hookSpecificOutput.decision);
    expect(decisions).toEqual([
      { behavior: "deny", message: "use tmp" },
      { behavior: "deny", message: "Denied in agent-hub" },
    ]);
  });

  it("a connection that is gone is failed: closed; no hold id is no_channel", async () => {
    expect(
      await hookResponder(false).responder.answer(request, {
        behavior: "allow",
        message: null,
        suggestion: null,
      }),
    ).toEqual({ kind: "failed", why: "closed" });
    expect(
      await hookResponder(true).responder.answer(
        { ...request, holdId: null },
        { behavior: "allow", message: null, suggestion: null },
      ),
    ).toEqual({ kind: "failed", why: "no_channel" });
  });
});

describe("ApprovalResponder (channel route, story 3.4)", () => {
  const ROUTED: RoutedRequest = {
    sessionId: "s1",
    channel: "route",
    hostRequestId: null,
    toolUseId: "toolu_1",
    pid: 4242,
    input: { command: "touch x" },
  };

  function routeResponder(result: PluginSendResult | "throw") {
    const sent: Array<{ target: PluginSendTarget; request: ControlRequest }> = [];
    let rescans = 0;
    const responder = new ApprovalResponder({
      link: () => undefined,
      timeoutMs: 5000,
      plugin: {
        send: async (target, request) => {
          sent.push({ target, request });
          return result === "throw" ? { ok: false, kind: "refused" } : result;
        },
        rescan: async () => {
          rescans += 1;
        },
      },
    });
    return { responder, sent, rescans: () => rescans };
  }

  it("allow sends answer_tool with the request's own input; deny the message or the default", async () => {
    const { responder, sent } = routeResponder({ ok: true });
    expect(
      await responder.answer(ROUTED, { behavior: "allow", message: null, suggestion: null }),
    ).toEqual({ kind: "ok" });
    await responder.answer(ROUTED, { behavior: "deny", message: "no", suggestion: null });
    await responder.answer(ROUTED, { behavior: "deny", message: null, suggestion: null });
    expect(sent.map((s) => s.target)).toEqual([
      { sessionId: "s1", pid: 4242 },
      { sessionId: "s1", pid: 4242 },
      { sessionId: "s1", pid: 4242 },
    ]);
    expect(sent.map((s) => s.request)).toEqual([
      {
        action: "answer_tool",
        toolUseId: "toolu_1",
        approved: true,
        updatedInput: { command: "touch x" },
      },
      { action: "answer_tool", toolUseId: "toolu_1", approved: false, reason: "no" },
      {
        action: "answer_tool",
        toolUseId: "toolu_1",
        approved: false,
        reason: DEFAULT_DENY_MESSAGE,
      },
    ]);
  });

  it("maps 404 to gone after a rescan, 409 to busy, anything else to route_failed", async () => {
    const answer = { behavior: "allow", message: null, suggestion: null } as const;
    const gone = routeResponder({ ok: false, kind: "not_holding", status: 404 });
    expect(await gone.responder.answer(ROUTED, answer)).toEqual({
      kind: "gone",
      code: "not_holding",
    });
    expect(gone.rescans()).toBe(1);
    const busy = routeResponder({ ok: false, kind: "busy", status: 409 });
    expect(await busy.responder.answer(ROUTED, answer)).toEqual({ kind: "failed", why: "busy" });
    for (const result of [
      { ok: false, kind: "status", status: 500 },
      { ok: false, kind: "refused" },
      { ok: false, kind: "timeout" },
      { ok: false, kind: "missing" },
      { ok: false, kind: "failing" },
    ] as const) {
      const other = routeResponder(result);
      expect(await other.responder.answer(ROUTED, answer)).toEqual({
        kind: "failed",
        why: "route_failed",
      });
      expect(other.rescans()).toBe(0);
    }
  });

  it("fails closed without a toolUseId or a plugin channel", async () => {
    const answer = { behavior: "allow", message: null, suggestion: null } as const;
    const { responder, sent } = routeResponder({ ok: true });
    expect(await responder.answer({ ...ROUTED, toolUseId: null }, answer)).toEqual({
      kind: "failed",
      why: "no_channel",
    });
    expect(sent).toEqual([]);
    const bare = new ApprovalResponder({ link: () => undefined, timeoutMs: 5000 });
    expect(await bare.answer(ROUTED, answer)).toEqual({ kind: "failed", why: "no_channel" });
  });
});

describe("FB-62: a Read outside the cwd for the uploads folder (amendment 2)", () => {
  /** What Claude Code offers for `Read` of a file in the session's uploads folder (spike S0). */
  const READ_RULE = {
    type: "addRules",
    rules: [{ toolName: "Read", ruleContent: "//Users/me/.agent-hub/uploads/s1/**" }],
    behavior: "allow",
    destination: "session",
  };

  it("host channel: allow with the chosen suggestion answers with that rule only", async () => {
    const { responder, sent } = responderWith(ack(true));
    const request = { ...REQUEST, input: { file_path: "/Users/me/.agent-hub/uploads/s1/a.png" } };
    await responder.answer(request, { behavior: "allow", message: null, suggestion: READ_RULE });
    expect(sent[0]?.frame).toMatchObject({
      behavior: "allow",
      updatedInput: request.input,
      updatedPermissions: [READ_RULE],
    });
  });

  it("host channel: a plain allow carries no updatedPermissions", async () => {
    const { responder, sent } = responderWith(ack(true));
    await responder.answer(REQUEST, { behavior: "allow", message: null, suggestion: null });
    expect(sent[0]?.frame).not.toHaveProperty("updatedPermissions");
  });

  it("hook channel: the held PermissionRequest decision carries the rule only on the user's pick", () => {
    const request: RoutedRequest = {
      ...REQUEST,
      channel: "hook",
      input: { file_path: "/Users/me/.agent-hub/uploads/s1/a.png" },
    };
    const picked = JSON.parse(
      hookDecisionBody(request, { behavior: "allow", message: null, suggestion: READ_RULE }),
    );
    expect(picked.hookSpecificOutput.decision).toEqual({
      behavior: "allow",
      updatedPermissions: [READ_RULE],
    });
    const once = JSON.parse(
      hookDecisionBody(request, { behavior: "allow", message: null, suggestion: null }),
    );
    expect(once.hookSpecificOutput.decision).not.toHaveProperty("updatedPermissions");
  });
});
