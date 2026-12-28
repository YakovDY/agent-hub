import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import {
  ErrorCodes,
  UPLOAD_LIMITS,
  UPLOAD_NAME_HEADER,
  type Upload,
  UploadId,
} from "@agent-hub/contract";
import { discardBody } from "@agent-hub/platform/linger";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { uploadRefusal } from "../domain/attachments.ts";
import { UploadError } from "../domain/uploads.ts";
import { getProject } from "../store/projects.ts";
import { leaving, serveFar, serveFile } from "./artifact-routes.ts";
import { UPLOAD_PATH } from "./body-limits.ts";
import { coreSees, revoked, stillPaired, whilePaired } from "./core-files.ts";
import { ApiError } from "./errors.ts";
import { rateLimited, requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

function toApiError(error: unknown): unknown {
  if (error instanceof UploadError) {
    const refusal = uploadRefusal(error);
    return new ApiError(refusal.status, refusal.code, refusal.message);
  }
  return error;
}

const UploadQuery = z.object({
  sessionId: z.string().min(1).max(128).optional(),
  /** FB-83 R6: the launch form's project, so that the file is staged on its computer. */
  projectId: z.string().min(1).max(128).optional(),
});

function unknownUpload(): unknown {
  return toApiError(new UploadError("upload_not_found"));
}

/** The whole refusal at once; it ends, and the connection with it, when the body is dealt with. */
export async function* refusalOf(request: IncomingMessage, text: string): AsyncGenerator<Buffer> {
  yield Buffer.from(text);
  await discardBody(request);
}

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
 *
 * Another hub (FB-83 R6) uploads to the sessions it may see or stages a file, drops only its own
 * uploads, and reads an image of such a session or one it staged itself.
 *
 * A session or project of another computer (`?sessionId=`, `?projectId=`): the call is passed
 * to that computer and nothing is kept here (`domain/machine-bytes.ts`).
 */
export function registerUploadRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.register(async (scope) => {
    // No built-in parser may buffer or parse an upload (`text/plain`, `application/json`).
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_request, payload, done) => done(null, payload));
    // Every refusal of an upload leaves its body unread, whichever check refused (token, query,
    // size, quota): the connection closes, but not before the client could read the refusal.
    scope.addHook("onSend", async (request, reply, payload) => {
      if (request.method !== "POST" || reply.statusCode < 400) return payload;
      reply.header("connection", "close");
      const { raw } = request;
      if (typeof payload !== "string" || raw.complete || raw.destroyed) return payload;
      reply.header("content-length", Buffer.byteLength(payload));
      return Readable.from(refusalOf(raw, payload), { objectMode: false });
    });
    const guards = [requireToken(ctx), rateLimited(ctx.auth.limits.upload)];

    scope.post<{ Querystring: Record<string, unknown> }>(
      UPLOAD_PATH,
      { onRequest: guards },
      async (request, reply): Promise<Upload> => {
        const query = UploadQuery.safeParse(request.query ?? {});
        if (!query.success) throw new ApiError(400, ErrorCodes.badRequest, "Invalid query.");
        const declared = request.headers["content-length"];
        const sessionId = query.data.sessionId ?? null;
        const { projectId } = query.data;
        const far = ctx.machineFiles?.owner(query.data);
        if (!far && sessionId === null && projectId !== undefined) {
          if (!getProject(ctx.db, projectId)) {
            throw new ApiError(404, ErrorCodes.projectNotFound, "Unknown project.");
          }
        }
        if (far && ctx.machineFiles) {
          // Refused before anything is dialled; the rest is for that computer to decide.
          if (declared === undefined) throw toApiError(new UploadError("length_required"));
          const length = Number(declared);
          if (!Number.isSafeInteger(length) || length < 0) {
            throw toApiError(new UploadError("bad_request"));
          }
          if (length > UPLOAD_LIMITS.videoBytes) {
            throw toApiError(new UploadError("upload_too_large"));
          }
          const upload = await ctx.machineFiles.upload(
            far,
            { name: nameOf(request.headers[UPLOAD_NAME_HEADER]), length },
            request.raw,
            leaving(reply),
          );
          return reply.code(201).send(upload);
        }
        const still = stillPaired(ctx, request);
        if (still !== undefined && sessionId !== null && !(await coreSees(ctx, sessionId))) {
          throw toApiError(new UploadError("session_not_found"));
        }
        const raw = request.raw as AsyncIterable<Buffer>;
        try {
          const upload = await ctx.uploads.receive({
            deviceId: request.deviceId ?? "unknown",
            name: nameOf(request.headers[UPLOAD_NAME_HEADER]),
            length: declared === undefined ? null : Number(declared),
            sessionId,
            body: still ? whilePaired(raw, still, () => request.raw.destroy()) : raw,
            abort: () => request.raw.destroy(),
          });
          // Any device may have been revoked while its bytes arrived: nothing of it is kept.
          if (ctx.auth.roleOf(request.deviceId ?? "") === null) {
            await ctx.uploads.remove(upload.uploadId);
            throw revoked();
          }
          return reply.code(201).send(upload);
        } catch (error) {
          throw toApiError(error);
        }
      },
    );

    scope.delete<{ Params: { uploadId: string }; Querystring: Record<string, unknown> }>(
      `${UPLOAD_PATH}/:uploadId`,
      { onRequest: guards },
      async (request, reply) => {
        const { uploadId } = request.params;
        if (
          request.deviceRole === "core" &&
          ctx.uploads.get(uploadId)?.deviceId !== request.deviceId
        ) {
          throw unknownUpload();
        }
        const far = ctx.machineFiles?.owner(request.query);
        if (far && ctx.machineFiles) {
          if (!UploadId.safeParse(uploadId).success) throw unknownUpload();
          await ctx.machineFiles.remove(far, uploadId);
          return reply.code(204).send();
        }
        try {
          await ctx.uploads.remove(uploadId);
        } catch (error) {
          throw toApiError(error);
        }
        return reply.code(204).send();
      },
    );

    scope.get<{ Params: { uploadId: string }; Querystring: Record<string, unknown> }>(
      `${UPLOAD_PATH}/:uploadId/content`,
      { onRequest: [requireToken(ctx), rateLimited(ctx.auth.limits.uploadRead)] },
      async (request, reply) => {
        const { uploadId } = request.params;
        const far = ctx.machineFiles?.owner(request.query);
        if (far && ctx.machineFiles) {
          if (!UploadId.safeParse(uploadId).success) throw unknownUpload();
          const file = await ctx.machineFiles.thumbnail(far, uploadId, leaving(reply));
          return serveFar(request, reply, file, false);
        }
        if (request.deviceRole === "core") {
          // Decided before anything else about the upload is told, its expiry included.
          const row = ctx.uploads.get(uploadId);
          const { sessionId } = request.query;
          const seen =
            row !== null &&
            // Asked for as a part of one conversation, it is not served out of another.
            (sessionId === undefined || row.sessionId === null || row.sessionId === sessionId) &&
            row.deletedAt === null &&
            row.kind === "image" &&
            (row.sessionId === null
              ? row.deviceId === request.deviceId
              : await coreSees(ctx, row.sessionId));
          if (!seen) throw unknownUpload();
        }
        let file: Awaited<ReturnType<typeof ctx.uploads.openImage>>;
        try {
          file = await ctx.uploads.openImage(uploadId);
        } catch (error) {
          throw toApiError(error);
        }
        return serveFile(reply, file, { download: false, still: stillPaired(ctx, request) });
      },
    );
  });
}
