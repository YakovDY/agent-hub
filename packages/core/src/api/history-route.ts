import { ErrorCodes, HISTORY_LIMIT, type ProjectHistory } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { BadCursor, HistoryUnavailable } from "../domain/history.ts";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/** `?limit` (1–200, default 50) and `?cursor` (from `nextCursor`); other keys are ignored. */
const HistoryQuery = z.object({
  limit: z
    .string()
    .regex(/^[0-9]{1,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(HISTORY_LIMIT.min).max(HISTORY_LIMIT.max))
    .optional(),
  cursor: z.string().min(1).optional(),
});

/**
 * `GET /api/v1/projects/:projectId/history` (R6, AD-26): the project's not-live sessions,
 * newest first. 400 `bad_request` for a bad `limit` or `cursor`, 404 `project_not_found`
 * (no SDK read), 503 `history_unavailable` when the SDK read fails.
 */
export function registerHistoryRoute(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Params: { projectId: string }; Querystring: Record<string, unknown> }>(
    "/api/v1/projects/:projectId/history",
    { onRequest: requireToken(ctx) },
    async (request): Promise<ProjectHistory> => {
      const query = HistoryQuery.safeParse(request.query ?? {});
      if (!query.success) {
        throw new ApiError(400, ErrorCodes.badRequest, "Invalid limit or cursor.");
      }
      let page: Awaited<ReturnType<ApiContext["history"]["read"]>>;
      try {
        page = await ctx.history.read(request.params.projectId, {
          limit: query.data.limit ?? HISTORY_LIMIT.default,
          cursor: query.data.cursor ?? null,
          now: ctx.auth.now(),
        });
      } catch (error) {
        if (error instanceof BadCursor) {
          throw new ApiError(400, ErrorCodes.badRequest, "Invalid limit or cursor.");
        }
        if (error instanceof HistoryUnavailable) {
          const agent = ctx.historyName?.() ?? null;
          throw new ApiError(
            503,
            ErrorCodes.historyUnavailable,
            `${agent === null ? "The" : `${agent}'s`} session list could not be read.`,
          );
        }
        throw error;
      }
      if (page === "project_not_found") {
        throw new ApiError(404, ErrorCodes.projectNotFound, "Unknown project.");
      }
      const foreign = request.deviceRole === "core" ? ctx.foreign : undefined;
      if (!foreign) return page;
      // FB-83 (AD-125): another machine's sessions and agents are not passed on.
      const own = (provider: string) => !foreign.provider(provider);
      return {
        ...page,
        items: page.items.filter(
          (item) => !foreign.session(item.sessionId) && own(item.provider ?? ""),
        ),
        ...(page.incomplete ? { incomplete: page.incomplete.filter(own) } : {}),
        ...(page.loading ? { loading: page.loading.filter(own) } : {}),
      };
    },
  );
}
