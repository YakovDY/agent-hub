import {
  ATTENTION_LIST_LIMIT,
  type Attention,
  AttentionId,
  type AttentionList,
  ErrorCodes,
  visibleText,
} from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { foreignRecord, NOTHING_FOREIGN, requestForCore } from "./depth.ts";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/** `?state` (open|recent, default open) and `?limit` (1–500, default 200); others ignored. */
const ListQuery = z.object({
  state: z.enum(["open", "recent"]).optional(),
  limit: z
    .string()
    .regex(/^[0-9]{1,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(ATTENTION_LIST_LIMIT.min).max(ATTENTION_LIST_LIMIT.max))
    .optional(),
});

/**
 * The detail as a person is to read it, for every interface and for another hub: nothing in it
 * is unseen or reorders the line. The producer keeps the request's own bytes. A question's texts
 * stay as they are, because they are answered by their exact text.
 */
function shown(attention: Attention): Attention {
  const { detail } = attention;
  if (detail === null) return attention;
  const text = (value: string | null) => (value === null ? null : visibleText(value));
  return {
    ...attention,
    detail: {
      ...detail,
      title: text(detail.title),
      description: text(detail.description),
      inputText: visibleText(detail.inputText),
      suggestions: detail.suggestions.map((suggestion) => ({
        ...suggestion,
        label: visibleText(suggestion.label),
        subject: text(suggestion.subject),
      })),
    },
  };
}

/**
 * `GET /api/v1/attention` (summaries only, AD-51) and `GET /api/v1/attention/{attentionId}`
 * (the display detail while the request is open, else `detail: null`; 404
 * `attention_not_found` for an unknown id). Both need a paired device's token. A request with
 * its detail on demand (FB-83) asks its provider here; 503 `channel_failed` when it did not come.
 */
export function registerAttentionRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Querystring: Record<string, unknown> }>(
    "/api/v1/attention",
    { onRequest: requireToken(ctx) },
    async (request): Promise<AttentionList> => {
      const parsed = ListQuery.safeParse(request.query ?? {});
      if (!parsed.success) {
        throw new ApiError(400, ErrorCodes.badRequest, "Invalid state or limit.");
      }
      const items = ctx.attention.list(
        parsed.data.state ?? "open",
        parsed.data.limit ?? ATTENTION_LIST_LIMIT.default,
      );
      if (request.deviceRole !== "core") return { items };
      const foreign = ctx.foreign ?? NOTHING_FOREIGN;
      // A summary names its project too, which is another machine's with or without its link.
      return {
        items: items.filter((item) => !foreignRecord(foreign, item)).map(requestForCore),
      };
    },
  );

  app.get<{ Params: { attentionId: string } }>(
    "/api/v1/attention/:attentionId",
    { onRequest: requireToken(ctx) },
    async (request): Promise<Attention> => {
      const { attentionId } = request.params;
      const known = AttentionId.safeParse(attentionId).success
        ? ctx.attention.get(attentionId)
        : null;
      // Decided before the read: a request of another machine is not there for a hub, and its
      // content is never asked for on that hub's behalf.
      const hidden =
        request.deviceRole === "core" &&
        known !== null &&
        ctx.foreign !== undefined &&
        foreignRecord(ctx.foreign, known.summary);
      const found = known === null || hidden ? null : await ctx.attention.read(attentionId);
      if (found === null) {
        throw new ApiError(404, ErrorCodes.attentionNotFound, "Unknown attention request.");
      }
      if (found === "unavailable") {
        throw new ApiError(503, ErrorCodes.channelFailed, "The request's detail did not come.");
      }
      const read = shown(found);
      return request.deviceRole === "core"
        ? { ...read, summary: requestForCore(read.summary) }
        : read;
    },
  );
}
