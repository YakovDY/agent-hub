import { basename } from "node:path";
import type { Readable } from "node:stream";
import { type ArtifactList, ErrorCodes } from "@agent-hub/contract";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { ArtifactError, type ServedFile } from "../domain/artifacts.ts";
import { TranscriptUnavailable } from "../domain/conversation.ts";
import { ApiError } from "./errors.ts";
import { requireToken } from "./request-auth.ts";
import type { ApiContext } from "./server.ts";

/** `?download=0|1` (default 0); other keys are ignored. */
const DownloadQuery = z.object({ download: z.enum(["0", "1"]).optional() });

/** `/file`: `?path` (1–4096 characters) plus `?download`. */
const FileQuery = DownloadQuery.extend({ path: z.string().min(1).max(4096) });

const STATUS: Record<ArtifactError["code"], number> = {
  session_not_found: 404,
  artifact_not_found: 404,
  artifact_missing: 404,
  file_not_found: 404,
  path_outside_project: 403,
  artifact_too_large: 413,
};

const MESSAGES: Record<ArtifactError["code"], string> = {
  session_not_found: "Unknown session.",
  artifact_not_found: "Unknown artifact.",
  artifact_missing: "The shared file is gone.",
  file_not_found: "No such file.",
  path_outside_project: "The file is outside the session's project.",
  artifact_too_large: "The file is larger than the hub serves.",
};

/** Domain failures as the contract's errors. */
function toApiError(error: unknown): unknown {
  if (error instanceof ArtifactError) {
    return new ApiError(STATUS[error.code], error.code, MESSAGES[error.code]);
  }
  if (error instanceof TranscriptUnavailable) {
    return new ApiError(
      503,
      ErrorCodes.transcriptUnavailable,
      "The session's history could not be read.",
    );
  }
  return error;
}

function parseQuery<T>(schema: z.ZodType<T>, query: unknown): T {
  const parsed = schema.safeParse(query ?? {});
  if (!parsed.success) throw new ApiError(400, ErrorCodes.badRequest, "Invalid query.");
  return parsed.data;
}

/**
 * Sends confined file bytes with the AD-45 headers: the extension table's type, `nosniff`, a
 * sandbox CSP, `no-store`; `attachment` for types not shown inline or on `download=1`; for an
 * artifact also `X-Agent-Hub-Changed`. The one place these headers are set.
 */
export function serveFile(
  reply: FastifyReply,
  file: Omit<ServedFile, "bytes"> & { bytes: Buffer | Readable; size?: number },
  options: { download: boolean },
): FastifyReply {
  reply
    .code(200)
    .header("content-type", file.mime.contentType)
    .header("x-content-type-options", "nosniff")
    .header("content-security-policy", "sandbox; default-src 'none'")
    .header("cache-control", "no-store");
  if (file.size !== undefined) reply.header("content-length", file.size);
  if (file.changed !== undefined) reply.header("x-agent-hub-changed", file.changed ? "1" : "0");
  if (options.download || !file.mime.inline) {
    reply.header(
      "content-disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(basename(file.path))}`,
    );
  }
  return reply.send(file.bytes);
}

/**
 * E02 story 6 (AD-45): `GET /api/v1/sessions/:sessionId/artifacts` (the session's artifact
 * index, newest first, re-checked), `GET /api/v1/artifacts/:artifactId/content` (the shared
 * file's current bytes) and `GET /api/v1/sessions/:sessionId/file?path=` (a file the
 * conversation mentions, nothing recorded). Bytes are read on request, confined to the
 * session's project root, and never kept.
 */
export function registerArtifactRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Params: { sessionId: string } }>(
    "/api/v1/sessions/:sessionId/artifacts",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request): Promise<ArtifactList> => {
      try {
        return { items: await ctx.artifacts.list(request.params.sessionId) };
      } catch (error) {
        throw toApiError(error);
      }
    },
  );

  app.get<{ Params: { artifactId: string }; Querystring: Record<string, unknown> }>(
    "/api/v1/artifacts/:artifactId/content",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request, reply) => {
      const query = parseQuery(DownloadQuery, request.query);
      let file: ServedFile;
      try {
        file = await ctx.artifacts.open(request.params.artifactId);
      } catch (error) {
        throw toApiError(error);
      }
      return serveFile(reply, file, { download: query.download === "1" });
    },
  );

  app.get<{ Params: { sessionId: string }; Querystring: Record<string, unknown> }>(
    "/api/v1/sessions/:sessionId/file",
    { onRequest: requireToken(ctx.auth.tokens) },
    async (request, reply) => {
      const query = parseQuery(FileQuery, request.query);
      let file: ServedFile;
      try {
        file = await ctx.artifacts.openFile(request.params.sessionId, query.path);
      } catch (error) {
        throw toApiError(error);
      }
      return serveFile(reply, file, { download: query.download === "1" });
    },
  );
}
