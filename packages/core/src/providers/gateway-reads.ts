/**
 * FB-49 P5: the API's listing ports (`SessionCommandsPort`, `ProjectModelsPort`) on the provider
 * gateway. A project-level read goes to the provider the request names, else the unprefixed one;
 * a session-level read goes to the session's own provider. With no such provider connected the
 * answers stay the empty ones the API always gave (`source: "none"`), also for a named provider
 * (`?provider=`, P14) that is unknown or not connected;
 * a provider that lacks the capability is the gateway's 422 `unsupported`.
 */
import { ErrorCodes, type ProjectModels, type SessionCommands } from "@agent-hub/contract";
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
  /** The provider of a read that names none; null when none is connected. */
  defaultProvider: () => string | null;
}

export function gatewayCommandsPort(options: GatewayReadsOptions): SessionCommandsPort {
  const { gateway, connected, defaultProvider } = options;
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
      const provider = options?.provider ?? defaultProvider();
      if (provider === null || !connected(provider))
        return { source: "none", fetchedAt: null, commands: [] };
      return gateway.call(targetOf(provider, options?.sessionId), "commands.list", {
        projectRoot: cwd,
        ...(options?.refresh ? { refresh: true } : {}),
        ...(options?.trusted ? { trusted: true } : {}),
        ...(options?.agent === undefined ? {} : { agent: options.agent }),
        ...(options?.sessionId === undefined ? {} : { forSessionId: options.sessionId }),
      });
    },
  };
}

export function gatewayModelsPort(options: GatewayReadsOptions): ProjectModelsPort {
  const { gateway, connected, defaultProvider } = options;
  return {
    async get(cwd, options): Promise<ProjectModels> {
      const provider = options?.provider ?? defaultProvider();
      if (provider === null || !connected(provider)) {
        return { source: "none", fetchedAt: null, models: [], defaultEffort: null };
      }
      return gateway.call(targetOf(provider, options?.sessionId), "models.list", {
        projectRoot: cwd,
        ...(options?.refresh ? { refresh: true } : {}),
        ...(options?.trusted ? { trusted: true } : {}),
        ...(options?.agent === undefined ? {} : { agent: options.agent }),
        ...(options?.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      });
    },
  };
}

/** A named session must be that provider's own: the gateway answers 404 otherwise. */
function targetOf(provider: string, sessionId: string | undefined): GatewayTarget {
  return sessionId === undefined ? { provider } : { provider, sessionId };
}

/** The provider is not connected (its session may still sit in the roster): 422 `unsupported`. */
function isUnavailable(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.code === ErrorCodes.unsupported &&
    error.details?.reason === "provider_unavailable"
  );
}
