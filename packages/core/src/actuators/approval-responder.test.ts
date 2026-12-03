/** Answer routing for `channel: host` (AD-54): the frame built, and acks mapped to outcomes. */
import type { AckFrame } from "@agent-hub/contract/host";
import { describe, expect, it } from "vitest";
import type { CommandResult, HostCommand } from "../adapters/host-link/link.ts";
import { ApprovalResponder, type RoutedRequest } from "./approval-responder.ts";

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

  it("allow writes the contract's decision body with updatedInput = the hook's own input", async () => {
    const { responder, written } = hookResponder(true);
    expect(
      await responder.answer(request, { behavior: "allow", message: "ignored", suggestion: null }),
    ).toEqual({ kind: "ok" });
    expect(written).toHaveLength(1);
    expect(written[0]?.id).toBe("hold_1");
    expect(JSON.parse(written[0]?.body as string)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow", updatedInput: INPUT },
      },
    });
  });

  it("allow with a suggestion sends exactly that object as updatedPermissions", async () => {
    const { responder, written } = hookResponder(true);
    await responder.answer(request, { behavior: "allow", message: null, suggestion });
    expect(JSON.parse(written[0]?.body as string).hookSpecificOutput.decision).toEqual({
      behavior: "allow",
      updatedInput: INPUT,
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
