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
      now: () => 1,
    },
    expectInterrupt: (id) => calls.push(`expect:${id}`),
    projectOf: () => "p1",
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

  it("is not ready before prepare", async () => {
    await expect(
      createControlOps(() => null)["session.interrupt"]({ sessionId: "s" }),
    ).rejects.toMatchObject({ code: "not_live" });
  });
});
