import {
  CONVERSATION_OUTLINE_LIMITS,
  CONVERSATION_PAGE_LIMIT,
  type ConversationOutline,
  type ConversationPage,
  ErrorCodes,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  BadConversationCursor,
  type PageRequest,
  SessionNotFound,
  SubagentNotFound,
  TranscriptMissing,
  TranscriptUnavailable,
} from "../domain/conversation.ts";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/**
 * `?limit` (1–500, default 200) and `?before` (an `olderCursor`); other keys are ignored. The
 * main conversation also takes `?after=<itemId>` (FB-83), not together with `before`.
 */
const ConversationQuery = z.object({
  limit: z
    .string()
    .regex(/^[0-9]{1,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(CONVERSATION_PAGE_LIMIT.min).max(CONVERSATION_PAGE_LIMIT.max))
    .optional(),
  before: z.string().min(1).max(1024).optional(),
  after: z.string().min(1).max(512).optional(),
});

function pageRequest(query: unknown): PageRequest & { after: string | null } {
  const parsed = ConversationQuery.safeParse(query ?? {});
  if (!parsed.success) {
    throw new ApiError(400, ErrorCodes.badRequest, "Invalid limit or before cursor.");
  }
  if (parsed.data.before !== undefined && parsed.data.after !== undefined) {
    throw new ApiError(400, ErrorCodes.badRequest, "Give before or after, not both.");
  }
  return {
    before: parsed.data.before ?? null,
    after: parsed.data.after ?? null,
    limit: parsed.data.limit ?? CONVERSATION_PAGE_LIMIT.default,
  };
}

/** `?q`: absent, or 2–200 characters after trimming. */
function outlineQuery(query: unknown): string | null {
  const raw = (query as { q?: unknown } | null | undefined)?.q;
  if (raw === undefined) return null;
  const q = typeof raw === "string" ? raw.trim() : "";
  const length = Array.from(q).length;
  if (
    length < CONVERSATION_OUTLINE_LIMITS.queryMin ||
    length > CONVERSATION_OUTLINE_LIMITS.queryMax
  ) {
    throw new ApiError(400, ErrorCodes.badRequest, "Invalid search text (2 to 200 characters).");
  }
  return q;
}

/** Domain failures as the contract's errors. */
function toApiError(error: unknown): unknown {
  if (error instanceof SessionNotFound) {
    return new ApiError(404, ErrorCodes.sessionNotFound, "Unknown session.");
  }
  if (error instanceof SubagentNotFound) {
    return new ApiError(404, ErrorCodes.subagentNotFound, "Unknown subagent of this session.");
  }
  if (error instanceof TranscriptMissing) {
    return new ApiError(404, ErrorCodes.transcriptMissing, "The session has no transcript.");
  }
  if (error instanceof TranscriptUnavailable) {
    return new ApiError(
      503,
      ErrorCodes.transcriptUnavailable,
      "The session's transcript could not be read.",
    );
  }
  if (error instanceof BadConversationCursor) {
    return new ApiError(400, ErrorCodes.badRequest, "Invalid limit or before cursor.");
  }
  return error;
}

/**
 * `GET /api/v1/sessions/:sessionId/conversation`, its `/outline[?q=]` (FB-17: user messages or
 * text matches over the whole transcript, read-only, nothing kept) and
 * `GET /api/v1/sessions/:sessionId/subagents/:agentId/conversation` (R1, AD-38): one page of
 * the conversation, newest page first. 400 `bad_request`, 404 `session_not_found` /
 * `subagent_not_found`, 404 `transcript_missing` (FB-113), 503 `transcript_unavailable`. Content is read on request and never
 * kept by the core.
 */
export function registerConversationRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Params: { sessionId: string }; Querystring: Record<string, unknown> }>(
    "/api/v1/sessions/:sessionId/conversation",
    { onRequest: requireToken(ctx) },
    async (request): Promise<ConversationPage> => {
      const page = pageRequest(request.query);
      try {
        const result =
          page.after === null
            ? await ctx.conversation.page(request.params.sessionId, page)
            : await ctx.conversation.catchUp(request.params.sessionId, page.after, page.limit);
        const record = ctx.roster.entry(request.params.sessionId)?.record;
        return record && record.removedAt !== null ? { ...result, removed: true } : result;
      } catch (error) {
        throw toApiError(error);
      }
    },
  );

  app.get<{ Params: { sessionId: string }; Querystring: Record<string, unknown> }>(
    "/api/v1/sessions/:sessionId/conversation/outline",
    { onRequest: requireToken(ctx) },
    async (request): Promise<ConversationOutline> => {
      const q = outlineQuery(request.query);
      try {
        return await ctx.conversation.outline(request.params.sessionId, q);
      } catch (error) {
        throw toApiError(error);
      }
    },
  );

  app.get<{
    Params: { sessionId: string; agentId: string };
    Querystring: Record<string, unknown>;
  }>(
    "/api/v1/sessions/:sessionId/subagents/:agentId/conversation",
    { onRequest: requireToken(ctx) },
    async (request): Promise<ConversationPage> => {
      const page = pageRequest(request.query);
      if (page.after !== null) {
        throw new ApiError(400, ErrorCodes.badRequest, "A subagent's trace has no after.");
      }
      try {
        return await ctx.conversation.subagentPage(
          request.params.sessionId,
          request.params.agentId,
          page,
        );
      } catch (error) {
        throw toApiError(error);
      }
    },
  );
}
