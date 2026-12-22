/**
 * FB-49 P6b: the store's delivery through the provider gateway. One call to the plugin's
 * `attention.answer` op carries the plugin's own checks and the delivery; its value says which of
 * the three outcomes it was, and a refusal (a bad suggestion, pins that no longer hold) is a
 * `refused` result the gateway maps to a 4xx. `gatewayDetail` is the same road for the content
 * of an on-demand request (FB-83, `attention.detail`).
 */
import { ErrorCodes } from "@agent-hub/contract";
import type { OpArgs, OpName, OpValue } from "@agent-hub/contract/provider/v2";
import { ApiError } from "../../api/errors.ts";
import { detailOf } from "./plugin-producer.ts";
import type { AttentionDelivery, AttentionDetailRead, DeliveryOutcome } from "./requests.ts";

/** The part of `ProviderGateway` the delivery uses. */
export interface DeliveryGateway {
  call<O extends OpName>(target: { provider: string }, op: O, args: OpArgs<O>): Promise<OpValue<O>>;
}

/** The plugin's value of `attention.answer` as the store's outcome. */
export function deliveryOfValue(value: OpValue<"attention.answer">): DeliveryOutcome {
  if (value.gone) return { kind: "gone", code: value.gone.code, resolvedBy: value.gone.resolvedBy };
  if (value.failed) return { kind: "failed", why: value.failed.why };
  return { kind: "ok" };
}

export function gatewayDelivery(gateway: () => DeliveryGateway): AttentionDelivery {
  return async (provider, key, input, rev) => {
    try {
      const value = await gateway().call({ provider }, "attention.answer", {
        key,
        behavior: input.behavior,
        ...(input.message !== undefined ? { message: input.message } : {}),
        ...(input.answers !== undefined ? { answers: input.answers } : {}),
        ...(input.suggestionId !== undefined ? { suggestionId: input.suggestionId } : {}),
        ...(rev !== null && rev !== undefined ? { rev } : {}),
      });
      return deliveryOfValue(value);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const refusedByPlugin =
        (error.statusCode === 400 && error.code === ErrorCodes.badRequest) ||
        (error.statusCode === 422 && error.code === ErrorCodes.notAnswerable);
      if (refusedByPlugin) {
        return {
          kind: "refused",
          outcome: {
            ok: false,
            status: error.statusCode,
            code: error.code,
            message: error.message,
            ...(error.details ? { details: error.details } : {}),
          },
        };
      }
      const code = error.details?.code;
      return { kind: "failed", why: typeof code === "string" ? code.slice(0, 64) : "error" };
    }
  };
}

export function gatewayDetail(gateway: () => DeliveryGateway): AttentionDetailRead {
  return async (provider, key, rev) => {
    try {
      const value = await gateway().call({ provider }, "attention.detail", {
        key,
        ...(rev !== null ? { rev } : {}),
      });
      return "gone" in value ? { kind: "gone" } : { kind: "ok", detail: detailOf(value.detail) };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const code = error.details?.code;
      return { kind: "failed", why: typeof code === "string" ? code.slice(0, 64) : "error" };
    }
  };
}
