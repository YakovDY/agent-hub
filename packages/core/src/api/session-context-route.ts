/**
 * FB-49 P11 (AD-118): `GET /api/v1/sessions/:sessionId/context`, the category breakdown of a
 * session's context window, asked from the session's provider through the gateway on each
 * request (nothing is stored). 401 without a token, 404 `session_not_found` for an unknown
 * session, 422 `unsupported` when the provider has no `context.categories` capability, 404
 * `not_found` when the provider has no breakdown for the session right now. Needs
 * `ctx.sessionContext`; without it the route is not registered.
 */
import { ErrorCodes, type SessionContextDetail } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

export function registerSessionContextRoute(app: FastifyInstance, ctx: ApiContext): void {
  const read = ctx.sessionContext;
  if (!read) return;
  app.get<{ Params: { sessionId: string } }>(
    "/api/v1/sessions/:sessionId/context",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<SessionContextDetail> => {
      const detail = await read(request.params.sessionId);
      if (detail === null) {
        throw new ApiError(404, ErrorCodes.notFound, "No context breakdown for this session.");
      }
      return detail;
    },
  );
}
