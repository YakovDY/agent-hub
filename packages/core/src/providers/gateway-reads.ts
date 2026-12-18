/**
 * FB-49 P5: the API's listing ports (`SessionCommandsPort`, `ProjectModelsPort`) on the provider
 * gateway. Commands and models are Claude's today (no other provider declares them), so a
 * project-level read goes to the `claude` provider; a session-level read goes to the session's
 * own provider. With no Claude connected the answers stay the empty ones the API always gave
 * (`source: "none"`); a provider that lacks the capability is the gateway's 422 `unsupported`.
 */
import { ErrorCodes, type ProjectModels, type SessionCommands } from "@agent-hub/contract";
import { CLAUDE_PROVIDER } from "@agent-hub/contract/provider";
import type { OpArgs, OpName, OpValue } from "@agent-hub/contract/provider/v2";
import { ApiError } from "../api/errors.ts";
import type { ProjectModelsPort, SessionCommandsPort } from "../api/steer-ports.ts";
import type { GatewayTarget } from "./gateway.ts";

/** The part of `ProviderGateway` and the runtime these ports use. */
export interface ReadGateway {
  call<O extends OpName>(target: GatewayTarget, op: O, args: OpArgs<O>): Promise<OpValue<O>>;
}

export interface GatewayReadsOptions {
  gateway: ReadGateway;
  /** True while the provider is connected and not off. */
  connected: (provider: string) => boolean;
}

export function gatewayCommandsPort(options: GatewayReadsOptions): SessionCommandsPort {
  const { gateway, connected } = options;
  return {
    async get(sessionId) {
      try {
        return await gateway.call({ sessionId }, "commands.list", { sessionId });
      } catch (error) {
        // An id the roster does not know (or a provider that went away) is "no such session".
        if (error instanceof ApiError && error.statusCode === 404) return null;
        if (isUnavailable(error)) return null;
        throw error;
      }
    },
    async getByCwd(cwd, options): Promise<SessionCommands> {
      if (!connected(CLAUDE_PROVIDER)) return { source: "none", fetchedAt: null, commands: [] };
      return gateway.call({ provider: CLAUDE_PROVIDER }, "commands.list", {
        projectRoot: cwd,
        ...(options?.refresh ? { refresh: true } : {}),
      });
    },
  };
}

export function gatewayModelsPort(options: GatewayReadsOptions): ProjectModelsPort {
  const { gateway, connected } = options;
  return {
    async get(cwd, options): Promise<ProjectModels> {
      if (!connected(CLAUDE_PROVIDER)) {
        return { source: "none", fetchedAt: null, models: [], defaultEffort: null };
      }
      return gateway.call({ provider: CLAUDE_PROVIDER }, "models.list", {
        projectRoot: cwd,
        ...(options?.refresh ? { refresh: true } : {}),
      });
    },
  };
}

/** The provider is not connected (its session may still sit in the roster): 422 `unsupported`. */
function isUnavailable(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.code === ErrorCodes.unsupported &&
    error.details?.reason === "provider_unavailable"
  );
}
