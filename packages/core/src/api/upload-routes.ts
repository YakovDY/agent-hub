import { ErrorCodes, UPLOAD_NAME_HEADER, type Upload } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { UploadError, type UploadErrorCode } from "../domain/uploads.ts";
import { serveFile } from "./artifact-routes.ts";
import { UPLOAD_PATH } from "./body-limits.ts";
import { ApiError } from "./errors.ts";
import { rateLimited, requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

const STATUS: Record<UploadErrorCode, number> = {
  bad_request: 400,
  session_not_found: 404,
  length_required: 411,
  upload_too_large: 413,
  upload_quota: 507,
  upload_not_found: 404,
  upload_expired: 409,
  upload_bound_elsewhere: 409,
  upload_sent: 409,
  too_many_in_flight: 429,
  unsafe_folder: 500,
  idle_timeout: 408,
};

const CODE: Record<UploadErrorCode, string> = {
  bad_request: ErrorCodes.badRequest,
  session_not_found: ErrorCodes.sessionNotFound,
  length_required: ErrorCodes.lengthRequired,
  upload_too_large: ErrorCodes.uploadTooLarge,
  upload_quota: ErrorCodes.uploadQuota,
  upload_not_found: ErrorCodes.uploadNotFound,
  upload_expired: ErrorCodes.uploadExpired,
  upload_bound_elsewhere: ErrorCodes.uploadBoundElsewhere,
  upload_sent: ErrorCodes.uploadSent,
  too_many_in_flight: ErrorCodes.rateLimited,
  unsafe_folder: ErrorCodes.internal,
  idle_timeout: ErrorCodes.badRequest,
};

const MESSAGE: Record<UploadErrorCode, string> = {
  bad_request: "Invalid upload.",
  session_not_found: "Unknown session.",
  length_required: "The upload needs a Content-Length.",
  upload_too_large: "The file is larger than the hub accepts.",
  upload_quota: "The hub has no room for this file.",
  upload_not_found: "Unknown upload.",
  upload_expired: "The upload has expired.",
  upload_bound_elsewhere: "The upload belongs to another session.",
  upload_sent: "The upload was already sent.",
  too_many_in_flight: "Too many uploads at once; try again later.",
  unsafe_folder: "Internal error.",
  idle_timeout: "The upload stalled.",
};

function toApiError(error: unknown): unknown {
  if (error instanceof UploadError) {
    return new ApiError(STATUS[error.code], CODE[error.code], MESSAGE[error.code]);
  }
  return error;
}

const UploadQuery = z.object({ sessionId: z.string().min(1).max(64).optional() });

/** The header's name, percent-decoded; an undecodable or oversized one is 400. */
function nameOf(header: string | string[] | undefined): string {
  if (header === undefined) return "";
  if (Array.isArray(header) || header.length > 2048) {
    throw new ApiError(400, ErrorCodes.badRequest, "Invalid upload name.");
  }
  try {
    return decodeURIComponent(header);
  } catch {
    throw new ApiError(400, ErrorCodes.badRequest, "Invalid upload name.");
  }
}

/**
 * FB-62 (D1, D8): `POST /api/v1/uploads` (one raw-body file; `?sessionId=` binds it at once),
 * `DELETE /api/v1/uploads/:uploadId` and `GET /api/v1/uploads/:uploadId/content` (images only,
 * for thumbnails). In its own plugin so the catch-all content-type parser hands the raw stream
 * to the handler (no buffering) for these routes only.
 */
export function registerUploadRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.register(async (scope) => {
    // No built-in parser may buffer or parse an upload (`text/plain`, `application/json`).
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_request, payload, done) => done(null, payload));
    // Every refusal of an upload leaves its body unread: close the connection instead of
    // draining it, whichever check refused (token, query, size, quota).
    scope.addHook("onSend", async (request, reply, payload) => {
      if (request.method === "POST" && reply.statusCode >= 400) reply.header("connection", "close");
      return payload;
    });
    const guards = [requireToken(ctx.auth.tokens), rateLimited(ctx.auth.limits.upload)];

    scope.post<{ Querystring: Record<string, unknown> }>(
      UPLOAD_PATH,
      { onRequest: guards },
      async (request, reply): Promise<Upload> => {
        const query = UploadQuery.safeParse(request.query ?? {});
        if (!query.success) throw new ApiError(400, ErrorCodes.badRequest, "Invalid query.");
        const declared = request.headers["content-length"];
        try {
          const upload = await ctx.uploads.receive({
            deviceId: request.deviceId ?? "unknown",
            name: nameOf(request.headers[UPLOAD_NAME_HEADER]),
            length: declared === undefined ? null : Number(declared),
            sessionId: query.data.sessionId ?? null,
            body: request.raw as AsyncIterable<Buffer>,
            abort: () => request.raw.destroy(),
          });
          return reply.code(201).send(upload);
        } catch (error) {
          throw toApiError(error);
        }
      },
    );

    scope.delete<{ Params: { uploadId: string } }>(
      `${UPLOAD_PATH}/:uploadId`,
      { onRequest: guards },
      async (request, reply) => {
        try {
          await ctx.uploads.remove(request.params.uploadId);
        } catch (error) {
          throw toApiError(error);
        }
        return reply.code(204).send();
      },
    );

    scope.get<{ Params: { uploadId: string } }>(
      `${UPLOAD_PATH}/:uploadId/content`,
      { onRequest: guards },
      async (request, reply) => {
        let file: Awaited<ReturnType<typeof ctx.uploads.openImage>>;
        try {
          file = await ctx.uploads.openImage(request.params.uploadId);
        } catch (error) {
          throw toApiError(error);
        }
        return serveFile(reply, file, { download: false });
      },
    );
  });
}
