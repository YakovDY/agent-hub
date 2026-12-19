import { ErrorCodes } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/errors.ts";
import { type DeliveryGateway, gatewayDelivery } from "./gateway-delivery.ts";

const input = { attentionId: "att_1", behavior: "allow" as const, deviceId: null };

function gatewayOf(result: unknown | Error): { gateway: DeliveryGateway; calls: unknown[] } {
  const calls: unknown[] = [];
  const gateway = {
    call: async (target: unknown, op: unknown, args: unknown) => {
      calls.push({ target, op, args });
      if (result instanceof Error) throw result;
      return result;
    },
  } as DeliveryGateway;
  return { gateway, calls };
}

describe("gatewayDelivery", () => {
  it("calls attention.answer on the provider and maps the three values", async () => {
    const ok = gatewayOf({});
    expect(await gatewayDelivery(() => ok.gateway)("claude", "k1", input)).toEqual({ kind: "ok" });
    expect(ok.calls).toEqual([
      {
        target: { provider: "claude" },
        op: "attention.answer",
        args: { key: "k1", behavior: "allow" },
      },
    ]);
    const gone = gatewayOf({ gone: { code: "not_holding", resolvedBy: "elsewhere" } });
    expect(await gatewayDelivery(() => gone.gateway)("claude", "k1", input)).toEqual({
      kind: "gone",
      code: "not_holding",
      resolvedBy: "elsewhere",
    });
    const failed = gatewayOf({ failed: { why: "busy" } });
    expect(await gatewayDelivery(() => failed.gateway)("claude", "k1", input)).toEqual({
      kind: "failed",
      why: "busy",
    });
  });

  it("sends the request's rev only when it has one (FB-49 P13)", async () => {
    const withRev = gatewayOf({});
    await gatewayDelivery(() => withRev.gateway)("ref", "k1", input, "r7");
    expect(withRev.calls[0]?.args).toEqual({ key: "k1", behavior: "allow", rev: "r7" });
    for (const rev of [null, undefined]) {
      const without = gatewayOf({});
      await gatewayDelivery(() => without.gateway)("ref", "k1", input, rev);
      expect(without.calls[0]?.args).toEqual({ key: "k1", behavior: "allow" });
    }
  });

  it("maps a plugin refusal to refused and any other gateway error to failed", async () => {
    const refused = gatewayOf(
      new ApiError(422, ErrorCodes.notAnswerable, "no", { answerAt: "terminal" }),
    );
    expect(await gatewayDelivery(() => refused.gateway)("claude", "k1", input)).toEqual({
      kind: "refused",
      outcome: {
        ok: false,
        status: 422,
        code: ErrorCodes.notAnswerable,
        message: "no",
        details: { answerAt: "terminal" },
      },
    });
    const timeout = gatewayOf(
      new ApiError(502, ErrorCodes.channelFailed, "x", { provider: "claude", code: "timeout" }),
    );
    expect(await gatewayDelivery(() => timeout.gateway)("claude", "k1", input)).toEqual({
      kind: "failed",
      why: "timeout",
    });
    const plain = gatewayOf(new ApiError(502, ErrorCodes.channelFailed, "x"));
    expect(await gatewayDelivery(() => plain.gateway)("claude", "k1", input)).toEqual({
      kind: "failed",
      why: "error",
    });
  });
});
