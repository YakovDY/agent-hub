/**
 * FB-49 P5: a gateway for tests that calls the Claude plugin's read ops in process, without a
 * runtime or a channel: the same handlers, the same result validation, the same error map the
 * real gateway applies, so conversation tests see what the API serves.
 */
import { ErrorCodes } from "@agent-hub/contract";
import {
  type OpArgs,
  type OpName,
  OpSchemas,
  ProviderError,
} from "@agent-hub/contract/provider/v2";
import type { ClaudeConversation } from "@agent-hub/provider-claude/conversation";
import { createReadOps, type ReadSide } from "@agent-hub/provider-claude/read-ops";
import { ApiError } from "../../src/api/errors.ts";
import type { ConversationGateway, GatewayTarget } from "../../src/domain/conversation.ts";
import { mapProviderError } from "../../src/providers/gateway.ts";
import { ProviderCallError } from "../../src/providers/runtime/runtime.ts";

export function pluginGateway(options: {
  conversation: ClaudeConversation;
  /** The provider of a roster session, or null when unknown. */
  providerOf: (sessionId: string) => string | null;
  side?: Partial<ReadSide>;
}): ConversationGateway {
  const side = {
    conversation: options.conversation,
    transcriptReader: { listSessions: async () => [] },
    heldTitle: () => null,
    onHistory: () => {},
    commands: {
      get: async () => null,
      getByCwd: async () => ({ source: "none", fetchedAt: null, commands: [] }),
    },
    models: {
      get: async () => ({ source: "none", fetchedAt: null, models: [], defaultEffort: null }),
    },
    ...options.side,
  } as ReadSide;
  const ops = createReadOps(() => side) as unknown as Record<
    OpName,
    (args: unknown) => Promise<unknown>
  >;
  return {
    async call<O extends OpName>(target: GatewayTarget, op: O, args: OpArgs<O>) {
      const provider =
        "provider" in target ? target.provider : options.providerOf(target.sessionId);
      if (provider === null)
        throw new ApiError(404, ErrorCodes.sessionNotFound, "Unknown session.");
      if (provider !== "claude") {
        throw new ApiError(422, ErrorCodes.unsupported, "The provider does not support this.", {
          reason: "capability_absent",
        });
      }
      try {
        const value = await ops[op]?.(args);
        return OpSchemas[op].value.parse(value) as never;
      } catch (error) {
        throw mapProviderError(
          "claude",
          error instanceof ProviderError
            ? new ProviderCallError(error.code, error.message, { details: error.details })
            : new ProviderCallError("internal"),
        );
      }
    },
  };
}
