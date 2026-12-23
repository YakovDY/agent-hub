/**
 * FB-49 P6: the control ops route through the sender and the host link, record the interrupt,
 * and carry every refusal as the API's own status and code.
 */
import { ErrorCodes } from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { type ControlSide, createControlOps } from "./control-ops.ts";

type Link = { command: ReturnType<typeof vi.fn> };

function side(over: Partial<ControlSide> = {}, link?: Link): ControlSide & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    sender: {
      channelFor: vi.fn(() =>
        link
          ? { ok: true as const, channel: "host" as const, link: link as never }
          : { ok: true as const, channel: "plugin" as const, pid: 7 },
      ),
      viaPlugin: vi.fn(async () => ({
        ok: true as const,
        delivery: "plugin" as const,
        messageId: null,
      })),
      send: vi.fn(async () => ({
        ok: true as const,
        delivery: "host" as const,
        messageId: "msg_1",
      })),
    },
    answers: {
      interrupt: vi.fn((d) => calls.push(`answer:${d.channel}:${d.deviceId}`)) as never,
      commit: vi.fn((_p, d) => calls.push(`commit:${d.kind}:${d.deviceId}`)) as never,
      abort: vi.fn(() => calls.push("abort")) as never,
      now: () => 1,
    },
    expectInterrupt: (id) => calls.push(`expect:${id}`),
    projectOf: () => "p1",
    models: {
      get: async () => ({
        source: "listing" as const,
        fetchedAt: null,
        models: [
          {
            value: "opus",
            displayName: "Opus",
            isDefault: true,
            effortLevels: ["low", "high"] as never,
          },
        ],
        defaultEffort: "low" as const,
      }),
    },
    cwdOf: () => "/p",
    launcher: {
      launch: vi.fn(async () => ({ ok: true as const, sessionId: "new", firstUuid: null })),
      continue: vi.fn(async () => ({ ok: true as const, sessionId: "old", firstUuid: null })),
    },
    projectIdOf: (root) => (root === "/p" ? "p1" : null),
    rosterHas: () => true,
    claudeUsable: () => true,
    modeApplied: vi.fn(),
    ...over,
  };
}

const attachments: never[] = [];

describe("control ops", () => {
  it("sends a message with the core's id and the device", async () => {
    const built = side();
    const ops = createControlOps(() => built);
    await expect(
      ops["session.message"]({
        sessionId: "s",
        text: "hi",
        attachments,
        origin: "user",
        hubMessageId: "msg_core",
        deviceId: "d1",
      }),
    ).resolves.toEqual({ delivery: "host", messageId: "msg_1" });
    expect(built.sender.send).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "msg_core", deviceId: "d1", origin: "user" }),
    );
  });

  it("hands a watchdog status ask to the sender with origin watchdog", async () => {
    const built = side();
    const ops = createControlOps(() => built);
    await ops["session.message"]({
      sessionId: "s",
      text: "status?",
      attachments,
      origin: "watchdog",
      hubMessageId: "msg_core",
    });
    expect(built.sender.send).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "watchdog", text: "status?" }),
    );
  });

  it("carries a sender refusal as `refused` with the API code", async () => {
    const built = side();
    (built.sender.send as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 409,
      code: ErrorCodes.channelBusy,
      message: "busy",
      details: { x: 1 },
    });
    const ops = createControlOps(() => built);
    await expect(
      ops["session.message"]({
        sessionId: "s",
        text: "hi",
        attachments,
        origin: "user",
        hubMessageId: "m",
      }),
    ).rejects.toMatchObject({
      code: "refused",
      details: { status: 409, code: ErrorCodes.channelBusy, message: "busy", details: { x: 1 } },
    });
  });

  it("interrupts a host: expects the turn end first, then records the answer", async () => {
    const link = { command: vi.fn(async () => ({ kind: "ack", ack: { ok: true } })) };
    const built = side({}, link);
    const ops = createControlOps(() => built);
    await expect(ops["session.interrupt"]({ sessionId: "s", deviceId: "d" })).resolves.toEqual({
      delivery: "host",
    });
    expect(built.calls).toEqual(["expect:s", "answer:host:d"]);
  });

  it("switches the permission mode through the host and leaves applying to its link", async () => {
    const link = {
      command: vi.fn(async () => ({
        kind: "ack",
        ack: { ok: true, detail: { permissionMode: "acceptEdits" } },
      })),
    };
    const modeApplied = vi.fn();
    const ops = createControlOps(() => side({ modeApplied }, link));
    await expect(
      ops["session.setPermissionMode"]({ sessionId: "s", mode: "plan" }),
    ).resolves.toEqual({ mode: "acceptEdits", delivery: "host" });
    expect(modeApplied).not.toHaveBeenCalled();
    link.command.mockResolvedValue({
      kind: "ack",
      ack: { ok: true, detail: { unconfirmed: true } },
    });
    await expect(
      ops["session.setPermissionMode"]({ sessionId: "s", mode: "plan" }),
    ).resolves.toEqual({ mode: null, delivery: "host" });
  });

  it("refuses bypassPermissions where the session was not launched with it", async () => {
    const link = { command: vi.fn(), bypassAllowed: false };
    const ops = createControlOps(() => side({}, link));
    await expect(
      ops["session.setPermissionMode"]({ sessionId: "s", mode: "bypassPermissions" }),
    ).rejects.toMatchObject({ details: { status: 400 } });
    expect(link.command).not.toHaveBeenCalled();
  });

  it("maps not_accepting to session_not_working and a dead link to channel_failed", async () => {
    const busy = {
      command: vi.fn(async () => ({ kind: "ack", ack: { ok: false, code: "not_accepting" } })),
    };
    await expect(
      createControlOps(() => side({}, busy))["session.interrupt"]({ sessionId: "s" }),
    ).rejects.toMatchObject({ details: { status: 409, code: ErrorCodes.sessionNotWorking } });
    const dead = { command: vi.fn(async () => ({ kind: "failed", why: "timeout" })) };
    await expect(
      createControlOps(() => side({}, dead))["session.stop"]({ sessionId: "s", interrupt: true }),
    ).rejects.toMatchObject({ details: { status: 502, code: ErrorCodes.channelFailed } });
  });

  it("interrupts through the IDE route and records it", async () => {
    const built = side();
    const ops = createControlOps(() => built);
    await expect(ops["session.interrupt"]({ sessionId: "s" })).resolves.toEqual({
      delivery: "plugin",
    });
    expect(built.calls).toEqual(["answer:plugin:null"]);
  });

  it("stops a host with the interrupt flag and refuses a plugin-held session", async () => {
    const link = { command: vi.fn(async () => ({ kind: "ack", ack: { ok: true } })) };
    const built = side({}, link);
    await createControlOps(() => built)["session.stop"]({ sessionId: "s", interrupt: false });
    expect(link.command).toHaveBeenCalledWith({ t: "stop", interrupt: false });
    expect(built.calls).toEqual([]);
    await expect(
      createControlOps(() => side())["session.stop"]({ sessionId: "s", interrupt: true }),
    ).rejects.toMatchObject({ code: "refused" });
  });

  it("switches a host's model and effort and reports the applied values", async () => {
    const link = {
      hostVersion: "9.9.9",
      command: vi.fn(async (frame: { t: string }) => ({
        kind: "ack",
        ack: { ok: true, detail: frame.t === "set_model" ? { model: "opus" } : { effort: "high" } },
      })),
    };
    const built = side({}, link);
    const ops = createControlOps(() => built);
    await expect(
      ops["session.setModel"]({ sessionId: "s", model: null, effort: "high" }),
    ).resolves.toEqual({
      model: { value: "opus", displayName: "opus" },
      effort: "high",
      delivery: "host",
    });
    expect(link.command).toHaveBeenCalledWith({ t: "set_model", model: "opus" });
    expect(link.command).toHaveBeenCalledWith({ t: "set_effort", level: "high" });
  });

  it("switches an IDE-held session's model and refuses an effort", async () => {
    const built = side();
    const ops = createControlOps(() => built);
    await expect(
      ops["session.setModel"]({ sessionId: "s", model: "sonnet" }),
    ).resolves.toMatchObject({
      model: { value: "sonnet" },
      delivery: "plugin",
    });
    expect(built.sender.viaPlugin).toHaveBeenCalledWith(
      "s",
      7,
      { action: "set_model", model: "sonnet" },
      null,
    );
    await expect(ops["session.setModel"]({ sessionId: "s", effort: "low" })).rejects.toMatchObject({
      details: { status: 422, details: { reason: "plugin_no_effort" } },
    });
  });

  it("launches in the registered project, mapping permissions, and commits the answer", async () => {
    const built = side();
    (built.launcher.launch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      sessionId: "new",
      firstUuid: null,
      answer: { pending: {}, kind: "launch", sdkUuid: "u", projectId: "p1" },
    });
    const ops = createControlOps(() => built);
    await expect(
      ops["session.launch"]({
        projectRoot: "/p",
        prompt: "go",
        attachments,
        options: { permissions: "plan" },
        model: "opus",
        deviceId: "d",
      }),
    ).resolves.toEqual({ sessionId: "new" });
    expect(built.launcher.launch).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p1", permissionMode: "plan", model: "opus" }),
    );
    expect(built.calls).toEqual(["commit:launch:d"]);
  });

  it("refuses an unknown root, a bad mode, a refused launch and a session that never came up", async () => {
    const built = side();
    const ops = createControlOps(() => built);
    const base = { prompt: "go", attachments, options: {} };
    await expect(ops["session.launch"]({ ...base, projectRoot: "/x" })).rejects.toMatchObject({
      details: { status: 404, code: ErrorCodes.projectNotFound },
    });
    await expect(
      ops["session.launch"]({ ...base, projectRoot: "/p", options: { permissions: "nope" } }),
    ).rejects.toMatchObject({ details: { status: 400 } });
    (built.launcher.launch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      status: 502,
      code: ErrorCodes.launchFailed,
      message: "x",
      details: { stage: "spawn" },
    });
    await expect(ops["session.launch"]({ ...base, projectRoot: "/p" })).rejects.toMatchObject({
      details: { status: 502, code: ErrorCodes.launchFailed, details: { stage: "spawn" } },
    });
    const gone = side({ rosterHas: () => false });
    (gone.launcher.launch as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      sessionId: "z",
      firstUuid: null,
      answer: { pending: {}, kind: "launch", sdkUuid: null, projectId: "p1" },
    });
    await expect(
      createControlOps(() => gone)["session.launch"]({ ...base, projectRoot: "/p" }),
    ).rejects.toMatchObject({ details: { status: 502, details: { stage: "init" } } });
    expect(gone.calls).toEqual(["abort"]);
  });

  it("continues with takeOver and the device, and describes the launch options", async () => {
    const built = side();
    const ops = createControlOps(() => built);
    await expect(
      ops["session.continue"]({
        sessionId: "old",
        text: "t",
        attachments,
        options: {},
        takeOver: true,
        deviceId: "d",
      }),
    ).resolves.toEqual({ sessionId: "old" });
    expect(built.launcher.continue).toHaveBeenCalledWith(
      expect.objectContaining({ takeOver: true, deviceId: "d" }),
    );
    await expect(ops["launch.describe"]({ projectRoot: "/p" })).resolves.toMatchObject({
      available: true,
      options: [{ id: "permissions" }],
    });
    const unusable = createControlOps(() => side({ claudeUsable: () => false }));
    await expect(unusable["launch.describe"]({ projectRoot: "/p" })).resolves.toMatchObject({
      available: false,
    });
  });

  it("describes the sign-in warning and the folder trust (FB-95), never blocking", async () => {
    const signedOut = { value: true };
    const ops = createControlOps(() => side(), {
      account: { isSignedOut: async () => signedOut.value },
      folderTrust: (root) => (root === "/p" ? "ask" : "trusted"),
    });
    await expect(ops["launch.describe"]({ projectRoot: "/p" })).resolves.toMatchObject({
      available: true,
      warningCode: "signed_out",
      folderTrust: "ask",
    });
    signedOut.value = false;
    const described = await ops["launch.describe"]({ projectRoot: "/q" });
    expect(described).toMatchObject({ available: true, folderTrust: "trusted" });
    expect(described).not.toHaveProperty("warningCode");
  });

  it("is not ready before prepare", async () => {
    await expect(
      createControlOps(() => null)["session.interrupt"]({ sessionId: "s" }),
    ).rejects.toMatchObject({ code: "not_live" });
  });
});
