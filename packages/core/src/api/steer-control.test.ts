/** FB-49 P6: the gateway-backed control port keeps the API's refusal shape. */
import { ErrorCodes } from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { mapProviderError } from "../providers/gateway.ts";
import { ProviderCallError } from "../providers/runtime/runtime.ts";
import { ApiError } from "./errors.ts";
import { type ControlGateway, gatewayControl, senderControl } from "./steer-control.ts";

const uploads = {} as never;

function control(call: ControlGateway["call"]) {
  return gatewayControl({ gateway: { call }, uploads });
}

describe("gatewayControl", () => {
  it("sends a message and reports the delivery", async () => {
    const call = vi.fn(async () => ({ delivery: "host", messageId: "m" }));
    const port = control(call as never);
    await expect(port.message({ sessionId: "s", text: "hi", deviceId: "d" })).resolves.toEqual({
      ok: true,
      delivery: "host",
      messageId: "m",
    });
    expect(call).toHaveBeenCalledWith(
      { sessionId: "s" },
      "session.message",
      expect.objectContaining({ text: "hi", origin: "user", deviceId: "d", attachments: [] }),
    );
  });

  it("turns an ApiError into a refusal with status, code and details", async () => {
    const port = control((async () => {
      throw new ApiError(409, ErrorCodes.channelBusy, "busy", { reason: "r" });
    }) as never);
    await expect(port.interrupt({ sessionId: "s" })).resolves.toEqual({
      ok: false,
      status: 409,
      code: ErrorCodes.channelBusy,
      message: "busy",
      details: { reason: "r" },
    });
  });

  it("stops with the interrupt flag", async () => {
    const call = vi.fn(async () => ({}));
    await expect(
      control(call as never).stop({ sessionId: "s", interrupt: false }),
    ).resolves.toEqual({
      ok: true,
    });
    expect(call).toHaveBeenCalledWith({ sessionId: "s" }, "session.stop", {
      sessionId: "s",
      interrupt: false,
    });
  });
});

describe("mapProviderError: refused", () => {
  const refused = (details: Record<string, unknown>) =>
    new ProviderCallError("refused", "x", { details });

  it("rebuilds the API error from a closed-list code", () => {
    const error = mapProviderError(
      "claude",
      refused({ status: 409, code: ErrorCodes.notHubHeld, message: "m", details: { a: 1 } }),
    );
    expect([error.statusCode, error.code, error.message, error.details]).toEqual([
      409,
      ErrorCodes.notHubHeld,
      "m",
      { a: 1 },
    ]);
  });

  it("falls to channel_failed for a code outside the closed list or a bad status", () => {
    for (const details of [
      { status: 409, code: "made_up", message: "m" },
      { status: 200, code: ErrorCodes.channelBusy, message: "m" },
      {},
    ]) {
      expect(mapProviderError("claude", refused(details)).code).toBe(ErrorCodes.channelFailed);
    }
  });
});

describe("gatewayControl: launch and continue", () => {
  const launchOptions = {
    gateway: { call: vi.fn() },
    uploads: {} as never,
    launch: { pick: vi.fn(async () => "claude") },
    rootOf: (id: string) => (id === "p1" ? "/proj" : null),
  };

  it("launches through the picked provider with the options merged", async () => {
    const call = vi.fn(async () => ({ sessionId: "claude:abc" }));
    const port = gatewayControl({ ...launchOptions, gateway: { call } as never });
    await expect(
      port.launch({
        projectId: "p1",
        prompt: "go",
        permissionMode: "plan",
        options: { x: "1" },
        model: "opus",
        deviceId: "d",
      }),
    ).resolves.toEqual({ ok: true, sessionId: "claude:abc", firstUuid: null });
    expect(call).toHaveBeenCalledWith(
      { provider: "claude" },
      "session.launch",
      expect.objectContaining({
        projectRoot: "/proj",
        options: { x: "1", permissions: "plan" },
        model: "opus",
        deviceId: "d",
        attachments: [],
      }),
    );
  });

  it("refuses an unknown project and a provider_required ambiguity with the API codes", async () => {
    const port = gatewayControl({
      ...launchOptions,
      launch: {
        pick: async () => {
          throw new ApiError(400, ErrorCodes.badRequest, "Name it.", {
            reason: "provider_required",
          });
        },
      },
    });
    await expect(port.launch({ projectId: "nope", prompt: "x" })).resolves.toMatchObject({
      ok: false,
      status: 404,
      code: ErrorCodes.projectNotFound,
    });
    await expect(port.launch({ projectId: "p1", prompt: "x" })).resolves.toMatchObject({
      ok: false,
      status: 400,
      details: { reason: "provider_required" },
    });
  });

  it("continues a roster session on its own provider and a history one on Claude", async () => {
    const call = vi.fn(async () => ({ sessionId: "s" }));
    const known = gatewayControl({
      ...launchOptions,
      gateway: { call, providerOf: (id: string) => (id === "s" ? "ref" : null) } as never,
    });
    await known.continue({ sessionId: "s", text: "t", takeOver: true });
    expect(call).toHaveBeenLastCalledWith(
      { sessionId: "s" },
      "session.continue",
      expect.objectContaining({ takeOver: true, options: {} }),
    );
    await known.continue({ sessionId: "old", text: "t" });
    expect(call).toHaveBeenLastCalledWith(
      { provider: "claude" },
      "session.continue",
      expect.anything(),
    );
  });
});

describe("mapProviderError: refused hardening", () => {
  it("never lets a plugin send an auth code or an odd status", () => {
    for (const details of [
      { status: 401, code: ErrorCodes.deviceUnknown, message: "m" },
      { status: 409, code: ErrorCodes.deviceUnknown, message: "m" },
      { status: 418, code: ErrorCodes.channelBusy, message: "m" },
    ]) {
      expect(mapProviderError("p", new ProviderCallError("refused", "x", { details })).code).toBe(
        ErrorCodes.channelFailed,
      );
    }
  });
});

describe("gatewayControl: the watchdog's status ask", () => {
  it("sends session.message with origin watchdog", async () => {
    const call = vi.fn(async () => ({ delivery: "host", messageId: "m" }));
    const port = control(call as never);
    await port.message({ sessionId: "s", text: "status?", origin: "watchdog" });
    expect(call).toHaveBeenCalledWith(
      { sessionId: "s" },
      "session.message",
      expect.objectContaining({ origin: "watchdog", text: "status?" }),
    );
  });
});

describe("senderControl.setModel: a partial switch", () => {
  it("carries the applied model when the effort frame fails after the model frame took", async () => {
    const acks = [
      { kind: "ack", ack: { ok: true, detail: { model: "claude-sonnet-x" } } },
      { kind: "ack", ack: { ok: false, code: "bad_frame" } },
    ];
    const command = vi.fn(async () => acks.shift());
    const port = senderControl({
      sender: {
        channelFor: () => ({
          ok: true,
          channel: "host",
          link: { hostVersion: "999.0.0", command },
        }),
      } as never,
      expectInterrupt: () => {},
      recordInterrupt: () => {},
      models: { get: async () => ({ models: [], defaultEffort: null }) } as never,
      cwdOf: () => "/p",
    });
    await expect(
      port.setModel({ sessionId: "s", model: "sonnet", effort: "high" }),
    ).resolves.toMatchObject({
      ok: false,
      status: 400,
      code: ErrorCodes.badRequest,
      details: { applied: { model: "claude-sonnet-x" } },
    });
  });
});
