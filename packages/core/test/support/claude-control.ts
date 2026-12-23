/**
 * FB-94: the hub's control port over the Claude plugin's control ops, in process and without a
 * runtime: the same `gatewayControl`, ledger and op handlers the core runs, the same result
 * validation and error map, so the API tests drive the path a message really takes.
 */

import {
  type OpArgs,
  type OpName,
  OpSchemas,
  ProviderError,
} from "@agent-hub/contract/provider/v2";
import { type ControlSide, createControlOps } from "@agent-hub/provider-claude/control-ops";
import { manifest } from "@agent-hub/provider-claude/plugin";
import { gatewayControl } from "../../src/api/steer-control.ts";
import type { PluginTurns } from "../../src/domain/plugin-turns.ts";
import { mapProviderError } from "../../src/providers/gateway.ts";
import { ProviderCallError } from "../../src/providers/runtime/runtime.ts";

type Options = Parameters<typeof gatewayControl>[0];

export function claudeControl(
  options: Omit<Options, "gateway" | "ledger" | "traits" | "defaultProvider"> & {
    side: ControlSide;
    turns: PluginTurns;
    providerOf: (sessionId: string) => string | null;
  },
) {
  const { side, turns, providerOf, ...rest } = options;
  const ops = createControlOps(() => side) as unknown as Record<
    OpName,
    (args: unknown) => Promise<unknown>
  >;
  return gatewayControl({
    ...rest,
    defaultProvider: () => "claude",
    ledger: (provider) => turns.ledgerFor(provider),
    traits: { of: () => manifest.hub ?? {}, coreSessionId: (_provider, own) => own },
    gateway: {
      providerOf,
      async call<O extends OpName>(_target: unknown, op: O, args: OpArgs<O>) {
        try {
          const value = await ops[op]?.(args);
          return OpSchemas[op].value.parse(value) as never;
        } catch (error) {
          throw mapProviderError(
            "claude",
            error instanceof ProviderError
              ? new ProviderCallError(error.code, error.message, { details: error.details })
              : error,
          );
        }
      },
    },
  });
}
