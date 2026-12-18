/**
 * FB-49 P8 (AD-113): `GET /api/v1/providers/:provider/usage` (the provider's last usage snapshot,
 * 404 `not_found` when it has none or the provider is unknown) and the command
 * `providers.refreshUsage` (an op `usage.refresh` through `UsageService`, throttled to once per
 * 30 s per provider; 422 `unsupported` when the provider is absent or has no `usage`
 * capability). Needs `ctx.usage`; without it neither is registered.
 */
import {
  CommandNames,
  ErrorCodes,
  ProvidersRefreshUsage,
  type UsageSnapshot,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { accepted, registerAsyncCommand, rejected } from "./commands.ts";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

export function registerUsageRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const usage = ctx.usage;
  if (!usage) return;
  app.get<{ Params: { provider: string } }>(
    "/api/v1/providers/:provider/usage",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<UsageSnapshot> => {
      const snapshot = usage.has(request.params.provider)
        ? usage.get(request.params.provider)
        : null;
      if (snapshot === null)
        throw new ApiError(404, ErrorCodes.notFound, "No usage for this provider.");
      return snapshot;
    },
  );

  registerAsyncCommand(app, ctx, {
    name: CommandNames.providersRefreshUsage,
    schema: ProvidersRefreshUsage,
    async run(body) {
      if (!usage.has(body.provider)) {
        return rejected(
          body.commandId,
          422,
          ErrorCodes.unsupported,
          "The provider does not report usage.",
          { reason: "capability_absent" },
        );
      }
      return accepted(body.commandId, { usage: await usage.refresh(body.provider) });
    },
  });
}
