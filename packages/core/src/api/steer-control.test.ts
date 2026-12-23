/** FB-49 P6: the gateway-backed control port keeps the API's refusal shape. */
import { ErrorCodes } from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { SessionNotFound, TranscriptUnavailable } from "../domain/conversation.ts";
import { UploadError } from "../domain/uploads.ts";
import { mapProviderError } from "../providers/gateway.ts";
import { ProviderCallError } from "../providers/runtime/runtime.ts";
import { ApiError } from "./errors.ts";
import { type ControlGateway, gatewayControl } from "./steer-control.ts";

const uploads = {} as never;

function control(call: ControlGateway["call"]) {
  return gatewayControl({ defaultProvider: () => "claude", gateway: { call }, uploads });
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

describe("gatewayControl: command ids (FB-83 R5)", () => {
  it("hands the API command id to the control ops, and none when there is none", async () => {
    const calls: Array<[string, { commandId?: string }]> = [];
    const port = control((async (_target: unknown, op: string, args: { commandId?: string }) => {
      calls.push([op, args]);
      return { delivery: "host", messageId: "m", sessionId: "s" };
    }) as never);
    const commandId = "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";
    await port.message({ sessionId: "s", text: "hi", commandId });
    await port.interrupt({ sessionId: "s", commandId });
    await port.stop({ sessionId: "s", interrupt: true, commandId });
    await port.setModel({ sessionId: "s", model: "m", commandId });
    await port.continue({ sessionId: "s", text: "go", commandId });
    await port.message({ sessionId: "s", text: "from the watchdog" });
    expect(calls.map(([op, args]) => [op, args.commandId])).toEqual([
      ["session.message", commandId],
      ["session.interrupt", commandId],
      ["session.stop", commandId],
      ["session.setModel", commandId],
      ["session.continue", commandId],
      ["session.message", undefined],
    ]);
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
    defaultProvider: () => "claude",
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
        commandId: "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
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
        commandId: "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
        attachments: [],
      }),
    );
  });

  describe("folder trust (FB-95)", () => {
    const trusting = (call: ReturnType<typeof vi.fn>, known = false) => {
      const marked: string[] = [];
      const port = gatewayControl({
        ...launchOptions,
        gateway: { call } as never,
        trust: { known: () => known, markTrusted: (id) => marked.push(id) },
      });
      return { port, marked };
    };
    const ops = (call: ReturnType<typeof vi.fn>) => call.mock.calls.map((c) => c[1]);

    it("refuses 409 when the plugin asks and the hub has no record, before anything starts", async () => {
      const call = vi.fn(async (_t: unknown, op: string) =>
        op === "launch.describe" ? { folderTrust: "ask" } : { sessionId: "x" },
      );
      const { port, marked } = trusting(call);
      await expect(port.launch({ projectId: "p1", prompt: "go" })).resolves.toMatchObject({
        ok: false,
        status: 409,
        code: ErrorCodes.folderTrustRequired,
      });
      expect(ops(call)).toEqual(["launch.describe"]);
      expect(marked).toEqual([]);
    });

    it("leaves the question to the computer that owns the project, and passes the answer on", async () => {
      const call = vi.fn(async () => ({ sessionId: "x" }));
      const marked: string[] = [];
      const port = gatewayControl({
        ...launchOptions,
        gateway: { call } as never,
        machineOf: { project: () => "pc", session: () => "pc" },
        trust: { known: () => true, markTrusted: (id) => marked.push(id) },
      });
      await port.launch({ projectId: "p1", prompt: "go" });
      await port.launch({ projectId: "p1", prompt: "go", trustFolder: true });
      expect(marked).toEqual([]);
      expect(ops(call)).toEqual(["session.launch", "session.launch"]);
      const sent = call.mock.calls.map((c) => (c as unknown as [unknown, unknown, object])[2]);
      expect(sent[0]).not.toHaveProperty("trustFolder");
      expect(sent[1]).toMatchObject({ trustFolder: true });
    });

    it("stores the answer before launching with trustFolder, and asks nobody", async () => {
      const call = vi.fn(async () => ({ sessionId: "x" }));
      const { port, marked } = trusting(call);
      await expect(
        port.launch({ projectId: "p1", prompt: "go", trustFolder: true }),
      ).resolves.toMatchObject({ ok: true });
      expect(marked).toEqual(["p1"]);
      expect(ops(call)).toEqual(["session.launch"]);
    });

    it("goes on without a call when the hub knows the project, or the plugin does not ask", async () => {
      const known = vi.fn(async () => ({ sessionId: "x" }));
      await trusting(known, true).port.launch({ projectId: "p1", prompt: "go" });
      expect(ops(known)).toEqual(["session.launch"]);
      const fine = vi.fn(async (_t: unknown, op: string) =>
        op === "launch.describe" ? { folderTrust: "trusted" } : { sessionId: "x" },
      );
      await expect(
        trusting(fine).port.launch({ projectId: "p1", prompt: "go" }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("refuses with its own error when the plugin cannot answer, never skipping the question", async () => {
      const call = vi.fn(async (_t: unknown, op: string) => {
        if (op === "launch.describe") throw new Error("down");
        return { sessionId: "x" };
      });
      await expect(
        trusting(call).port.launch({ projectId: "p1", prompt: "go" }),
      ).resolves.toMatchObject({ ok: false, status: 502, code: ErrorCodes.launchFailed });
      expect(ops(call)).toEqual(["launch.describe"]);
    });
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

describe("gatewayControl: continuing a session only a history knows (FB-49 P14)", () => {
  const launchOptions = {
    defaultProvider: () => "claude",
    gateway: { call: vi.fn() },
    uploads: {} as never,
    launch: { pick: vi.fn(async () => "claude") },
    rootOf: (id: string) => (id === "p1" ? "/proj" : null),
  };

  it("goes to the provider the id names, with that provider's ledger", async () => {
    const call = vi.fn(async () => ({ sessionId: "ref:h1" }));
    const ledger = {
      begin: vi.fn(() => ({ t: 1 })),
      commit: vi.fn(),
      abort: vi.fn(),
      interrupt: vi.fn(),
    };
    const port = gatewayControl({
      ...launchOptions,
      gateway: {
        call,
        providerOf: () => null,
        providerByPrefix: (id: string) => (id.startsWith("ref:") ? "ref" : null),
      } as never,
      ledger: (provider) => (provider === "ref" ? (ledger as never) : null),
    });
    await expect(port.continue({ sessionId: "ref:h1", text: "t" })).resolves.toMatchObject({
      ok: true,
      sessionId: "ref:h1",
    });
    expect(call).toHaveBeenLastCalledWith(
      { provider: "ref", sessionId: "ref:h1" },
      "session.continue",
      expect.objectContaining({ sessionId: "ref:h1", text: "t" }),
    );
    expect(ledger.begin).toHaveBeenCalledWith("continue", "t", "ref:h1", expect.any(String));
    expect(ledger.commit).toHaveBeenCalled();
  });

  it("never reaches the plugin for an id its history does not list (404) or cannot read (503)", async () => {
    const call = vi.fn(async () => ({ sessionId: "ref:h1" }));
    const make = (error: unknown) =>
      gatewayControl({
        ...launchOptions,
        gateway: { call, providerOf: () => null, providerByPrefix: () => "ref" } as never,
        locate: async () => {
          throw error;
        },
      });
    await expect(
      make(new SessionNotFound()).continue({ sessionId: "ref:h1", text: "t" }),
    ).resolves.toMatchObject({ ok: false, status: 404, code: ErrorCodes.sessionNotFound });
    await expect(
      make(new TranscriptUnavailable()).continue({ sessionId: "ref:h1", text: "t" }),
    ).resolves.toMatchObject({ ok: false, status: 503, code: ErrorCodes.transcriptUnavailable });
    expect(call).not.toHaveBeenCalled();
  });

  it("checks the location before the ledger and the op", async () => {
    const order: string[] = [];
    const call = vi.fn(async () => {
      order.push("call");
      return { sessionId: "ref:h1" };
    });
    const ledger = {
      begin: vi.fn(() => {
        order.push("ledger");
        return { t: 1 };
      }),
      commit: vi.fn(),
      abort: vi.fn(),
      interrupt: vi.fn(),
    };
    const port = gatewayControl({
      ...launchOptions,
      gateway: { call, providerOf: () => null, providerByPrefix: () => "ref" } as never,
      ledger: () => ledger as never,
      locate: async () => {
        order.push("locate");
      },
    });
    await port.continue({ sessionId: "ref:h1", text: "t" });
    expect(order).toEqual(["locate", "ledger", "call"]);
  });

  it("leaves the look for a machine's session to that computer (FB-83 R5)", async () => {
    const locate = vi.fn(async () => {
      throw new TranscriptUnavailable();
    });
    const port = gatewayControl({
      ...launchOptions,
      gateway: {
        call: async () => {
          throw new ApiError(502, ErrorCodes.machineUnreachable, "away");
        },
        providerOf: () => null,
        providerByPrefix: () => "pc",
      } as never,
      machineOf: { project: () => "pc", session: () => "pc" },
      locate,
    });
    // Away: "unreachable", not a history that could not be read.
    await expect(port.continue({ sessionId: "pc:h1", text: "t" })).resolves.toMatchObject({
      ok: false,
      status: 502,
      code: ErrorCodes.machineUnreachable,
    });
    expect(locate).not.toHaveBeenCalled();
  });

  it("falls back to Claude for an id no other provider owns, and refuses a provider without continue", async () => {
    const call = vi.fn(async () => ({ sessionId: "old" }));
    const port = gatewayControl({
      ...launchOptions,
      gateway: { call, providerOf: () => null, providerByPrefix: () => null } as never,
    });
    await port.continue({ sessionId: "old", text: "t" });
    expect(call).toHaveBeenLastCalledWith(
      { provider: "claude" },
      "session.continue",
      expect.anything(),
    );
    const refusing = gatewayControl({
      ...launchOptions,
      gateway: {
        call: async () => {
          throw new ApiError(422, ErrorCodes.unsupported, "no", { reason: "capability_absent" });
        },
        providerOf: () => null,
        providerByPrefix: () => "ref",
      } as never,
    });
    await expect(refusing.continue({ sessionId: "ref:h1", text: "t" })).resolves.toMatchObject({
      ok: false,
      status: 422,
      code: ErrorCodes.unsupported,
    });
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

describe("gatewayControl: the hub-message ledger of a plugin (FB-49 P12)", () => {
  const ticket = { kind: "message" } as never;

  function ledgerPort(call: ControlGateway["call"], withLedger = true, uploadsFake = uploads) {
    const ledger = {
      begin: vi.fn(() => ticket),
      commit: vi.fn(),
      abort: vi.fn(),
      interrupt: vi.fn(),
    };
    const port = gatewayControl({
      gateway: { call, providerOf: (id: string) => (id === "ref:s" ? "ref" : null) },
      uploads: uploadsFake,
      launch: { pick: async () => "ref" },
      rootOf: () => "/proj",
      ledger: (provider) => (withLedger && provider === "ref" ? ledger : null),
    });
    return { port, ledger };
  }

  it("registers the text before the op and commits it when the op took", async () => {
    const order: string[] = [];
    const call = vi.fn(async () => {
      order.push("call");
      return { delivery: "host", messageId: "m" };
    });
    const { port, ledger } = ledgerPort(call as never);
    ledger.begin.mockImplementation((() => {
      order.push("begin");
      return ticket;
    }) as never);
    await port.message({ sessionId: "ref:s", text: "hi", deviceId: "d" });
    expect(order).toEqual(["begin", "call"]);
    expect(ledger.begin).toHaveBeenCalledWith("message", "hi", "ref:s", expect.any(String));
    expect(ledger.commit).toHaveBeenCalledWith(ticket, { channel: "host", deviceId: "d" });
    expect(ledger.abort).not.toHaveBeenCalled();
  });

  it("aborts when the op fails and keeps the refusal", async () => {
    const { port, ledger } = ledgerPort((async () => {
      throw new ApiError(409, ErrorCodes.channelBusy, "busy");
    }) as never);
    await expect(port.message({ sessionId: "ref:s", text: "hi" })).resolves.toMatchObject({
      ok: false,
      status: 409,
    });
    expect(ledger.abort).toHaveBeenCalledWith(ticket);
    expect(ledger.commit).not.toHaveBeenCalled();
  });

  it.each([
    ["nothing was sent: what was staged is staged again", ErrorCodes.channelBusy, {}, 1, 0],
    ["it is unknown: the files stay the session's", ErrorCodes.channelFailed, {}, 0, 0],
    ["the agent had it: marked sent", ErrorCodes.launchFailed, { delivered: true }, 0, 1],
  ])("a failed message with files, %s", async (_name, code, details, released, sent) => {
    const row = { id: "upl_1", safeName: "a", kind: "text", mime: "text/plain", bytes: 1 };
    const fake = {
      reserve: vi.fn(),
      unreserve: vi.fn(),
      get: () => ({ ...row, deletedAt: null, sentAt: null, sessionId: null, expiresAt: 1 }),
      isExpired: () => false,
      pathOf: () => import.meta.filename,
      checkMessage: vi.fn(),
      bind: vi.fn(async () => ({ ...row, sessionId: "ref:s", expiresAt: 1 })),
      unbind: vi.fn(async () => undefined),
      markSent: vi.fn(),
      prepareSessionDir: vi.fn(async () => "/u/s"),
    };
    const ledger = { begin: vi.fn(() => ticket), commit: vi.fn(), abort: vi.fn() };
    const port = gatewayControl({
      gateway: {
        call: (async () => {
          throw new ApiError(502, code, "x", { stage: "init", ...details });
        }) as never,
        providerOf: () => "ref",
      },
      uploads: fake as never,
      launch: { pick: async () => "ref" },
      rootOf: () => "/proj",
      ledger: () => ({ ...ledger, interrupt: vi.fn() }),
      traits: { of: () => ({ proposedIds: true }), coreSessionId: (_p, own) => own },
    });
    await expect(
      port.message({ sessionId: "ref:s", text: "see", attachments: ["upl_1"] }),
    ).resolves.toEqual({
      ok: false,
      status: 502,
      code,
      message: "x",
      details: { stage: "init" },
    });
    expect(ledger.abort).toHaveBeenCalledWith(ticket);
    expect(fake.unbind).toHaveBeenCalledTimes(released);
    expect(fake.markSent).toHaveBeenCalledTimes(sent);
    expect(fake.unreserve).toHaveBeenCalled();
  });

  it("the watchdog's ask is a ledger kind of its own", async () => {
    const { port, ledger } = ledgerPort((async () => ({
      delivery: "host",
      messageId: "m",
    })) as never);
    await port.message({ sessionId: "ref:s", text: "status?", origin: "watchdog" });
    expect(ledger.begin).toHaveBeenCalledWith("watchdog", "status?", "ref:s", expect.any(String));
  });

  it("a provider that keeps its own ledger (null) is not touched", async () => {
    const call = vi.fn(async () => ({ delivery: "host", messageId: "m" }));
    const { port, ledger } = ledgerPort(call as never, false);
    await port.message({ sessionId: "ref:s", text: "hi" });
    expect(ledger.begin).not.toHaveBeenCalled();
    expect(call).toHaveBeenCalled();
  });

  it("a launch registers before the op, commits with the new session id, aborts on failure", async () => {
    const call = vi.fn(async () => ({ sessionId: "ref:new" }));
    const { port, ledger } = ledgerPort(call as never);
    await port.launch({ projectId: "p1", prompt: "go", deviceId: "d" } as never);
    expect(ledger.begin).toHaveBeenCalledWith("launch", "go", null);
    expect(ledger.commit).toHaveBeenCalledWith(ticket, {
      sessionId: "ref:new",
      channel: "host",
      deviceId: "d",
    });
    const failing = ledgerPort((async () => {
      throw new ApiError(502, ErrorCodes.channelFailed, "x");
    }) as never);
    await failing.port.launch({ projectId: "p1", prompt: "go" } as never);
    expect(failing.ledger.abort).toHaveBeenCalledWith(ticket);
    expect(failing.ledger.commit).not.toHaveBeenCalled();
  });

  it("continue is a ledger send of kind continue", async () => {
    const { port, ledger } = ledgerPort((async () => ({ sessionId: "ref:s" })) as never);
    await port.continue({ sessionId: "ref:s", text: "again" });
    expect(ledger.begin).toHaveBeenCalledWith("continue", "again", "ref:s", expect.any(String));
    expect(ledger.commit).toHaveBeenCalled();
  });

  it("an accepted interrupt is recorded with its channel", async () => {
    const { port, ledger } = ledgerPort((async () => ({ delivery: "plugin" })) as never);
    await port.interrupt({ sessionId: "ref:s", deviceId: "d" });
    expect(ledger.interrupt).toHaveBeenCalledWith("ref:s", "plugin", "d");
  });

  it("uploads are bound, given to the plugin as paths beside the text and marked sent", async () => {
    const row = {
      id: "upl_01",
      sessionId: null,
      deletedAt: null,
      sentAt: null,
      expiresAt: Date.now() + 3_600_000,
      safeName: "a.txt",
      kind: "file",
      mime: "text/plain",
      bytes: 3,
    };
    const fake = {
      get: () => row,
      isExpired: () => false,
      pathOf: () => import.meta.filename,
      checkMessage: () => undefined,
      reserve: vi.fn(),
      unreserve: vi.fn(),
      bind: vi.fn(async () => ({ ...row, sessionId: "ref:s" })),
      sessionDir: () => "/up/x",
      markSent: vi.fn(),
      ttlHours: 24,
    };
    const call = vi.fn(async () => ({ delivery: "host", messageId: "m" }));
    const { port, ledger } = ledgerPort(call as never, true, fake as never);
    await port.message({ sessionId: "ref:s", text: "see", attachments: ["upl_01"] });
    expect(fake.bind).toHaveBeenCalledWith("upl_01", "ref:s");
    expect(call).toHaveBeenCalledWith(
      { sessionId: "ref:s" },
      "session.message",
      expect.objectContaining({
        text: "see",
        attachments: [expect.objectContaining({ uploadId: "upl_01", name: "a.txt" })],
      }),
    );
    expect(ledger.begin).toHaveBeenCalledWith("message", "see", "ref:s", expect.any(String));
    expect(fake.markSent).toHaveBeenCalledWith(["upl_01"], expect.stringMatching(/^msg_/));
    expect(fake.unreserve).toHaveBeenCalled();
  });
});

describe("gatewayControl: files of a plugin's launch (FB-49 P13)", () => {
  const ticket = { kind: "launch" } as never;
  const row = {
    id: "upl_01",
    sessionId: null,
    deletedAt: null,
    sentAt: null,
    expiresAt: Date.now() + 3_600_000,
    safeName: "a.txt",
    kind: "text",
    mime: "text/plain",
    bytes: 3,
  };
  const fakeUploads = () => ({
    get: () => row,
    isExpired: () => false,
    pathOf: () => import.meta.filename,
    checkMessage: () => undefined,
    reserve: vi.fn(),
    unreserve: vi.fn(),
    adoptLaunched: vi.fn(async () => undefined),
    bind: vi.fn(),
    markSent: vi.fn(),
  });
  function port(call: ControlGateway["call"], fake: ReturnType<typeof fakeUploads>, ledger = true) {
    return gatewayControl({
      defaultProvider: () => "claude",
      gateway: { call },
      uploads: fake as never,
      launch: { pick: async () => (ledger ? "ref" : "claude") },
      rootOf: () => "/proj",
      ledger: (provider) =>
        provider === "ref"
          ? ({ begin: () => ticket, commit: vi.fn(), abort: vi.fn(), interrupt: vi.fn() } as never)
          : null,
    });
  }

  it("reserves the ids around the launch, adopts them with the new session id and releases", async () => {
    const fake = fakeUploads();
    const order: string[] = [];
    fake.reserve.mockImplementation((() => order.push("reserve")) as never);
    fake.adoptLaunched.mockImplementation((async () => order.push("adopt")) as never);
    fake.unreserve.mockImplementation((() => order.push("unreserve")) as never);
    const call = vi.fn(async () => {
      order.push("call");
      return { sessionId: "ref:new" };
    });
    const result = await port(call as never, fake).launch({
      projectId: "p1",
      prompt: "go",
      attachments: ["upl_01", "upl_01"],
    } as never);
    expect(result).toMatchObject({ ok: true, sessionId: "ref:new" });
    expect(order).toEqual(["reserve", "call", "adopt", "unreserve"]);
    expect(fake.reserve).toHaveBeenCalledWith(["upl_01"]);
    expect(fake.adoptLaunched).toHaveBeenCalledWith(
      "upl_01".split(","),
      "ref:new",
      expect.stringMatching(/^msg_/),
    );
    // The plugin got the staged path beside the prompt, which is not changed.
    expect(call).toHaveBeenCalledWith(
      { provider: "ref" },
      "session.launch",
      expect.objectContaining({
        prompt: "go",
        attachments: [expect.objectContaining({ uploadId: "upl_01", path: import.meta.filename })],
      }),
    );
  });

  it("a failed launch leaves the files staged and reusable: nothing adopted, reservation released", async () => {
    const fake = fakeUploads();
    const result = await port(
      (async () => {
        throw new ApiError(502, ErrorCodes.launchFailed, "x");
      }) as never,
      fake,
    ).launch({ projectId: "p1", prompt: "go", attachments: ["upl_01"] } as never);
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(fake.adoptLaunched).not.toHaveBeenCalled();
    expect(fake.markSent).not.toHaveBeenCalled();
    expect(fake.unreserve).toHaveBeenCalledWith(["upl_01"]);
  });

  it("a concurrent use is upload_sent and the plugin is never called", async () => {
    const fake = fakeUploads();
    fake.reserve.mockImplementation((() => {
      throw new UploadError("upload_sent");
    }) as never);
    const call = vi.fn();
    const result = await port(call as never, fake).launch({
      projectId: "p1",
      prompt: "go",
      attachments: ["upl_01"],
    } as never);
    expect(result).toMatchObject({ ok: false, status: 409, code: ErrorCodes.uploadSent });
    expect(call).not.toHaveBeenCalled();
    expect(fake.unreserve).not.toHaveBeenCalled();
  });

  it("a provider without a core ledger (Claude) keeps its path: no reservation, no adoption", async () => {
    const fake = fakeUploads();
    const call = vi.fn(async () => ({ sessionId: "claude:x" }));
    await port(call as never, fake, false).launch({
      projectId: "p1",
      prompt: "go",
      attachments: ["upl_01"],
    } as never);
    expect(fake.reserve).not.toHaveBeenCalled();
    expect(fake.adoptLaunched).not.toHaveBeenCalled();
    expect(fake.unreserve).not.toHaveBeenCalled();
  });
});
