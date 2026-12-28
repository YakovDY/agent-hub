/** FB-72: a model switch that took and an effort switch that failed. */
import { ErrorCodes } from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { createSteer } from "./steer.ts";

describe("setModel: a partial switch", () => {
  it("carries the applied model when the effort frame fails after the model frame took", async () => {
    const acks = [
      { kind: "ack", ack: { ok: true, detail: { model: "claude-sonnet-x" } } },
      { kind: "ack", ack: { ok: false, code: "bad_frame" } },
    ];
    const command = vi.fn(async () => acks.shift());
    const steer = createSteer({
      sender: {
        channelFor: () => ({
          ok: true,
          channel: "host",
          link: { hostVersion: "999.0.0", command },
        }),
      } as never,
      expectInterrupt: () => {},
      models: { get: async () => ({ models: [], defaultEffort: null }) } as never,
      cwdOf: () => "/p",
    });
    await expect(
      steer.setModel({ sessionId: "s", model: "sonnet", effort: "high" }),
    ).resolves.toMatchObject({
      ok: false,
      status: 400,
      code: ErrorCodes.badRequest,
      details: { applied: { model: "claude-sonnet-x" } },
    });
  });
});
