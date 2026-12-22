import { basename } from "node:path";
import { Readable } from "node:stream";
import { type ArtifactList, ErrorCodes } from "@agent-hub/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ArtifactError, type ServedFile } from "../domain/artifacts.ts";
import { TranscriptUnavailable } from "../domain/conversation.ts";
import type { FarFile } from "../domain/machine-bytes.ts";
import { coreSees, cutWhenRevoked, revoked, stillPaired } from "./core-files.ts";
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

/** A `core` device is not told that a path leads out of the project: there is nothing there. */
function unseen(error: unknown, as: "artifact_not_found" | "file_not_found"): unknown {
  return error instanceof ArtifactError && error.code === "path_outside_project"
    ? new ArtifactError(as)
    : error;
}

function parseQuery<T>(schema: z.ZodType<T>, query: unknown): T {
  const parsed = schema.safeParse(query ?? {});
  if (!parsed.success) throw new ApiError(400, ErrorCodes.badRequest, "Invalid query.");
  return parsed.data;
}

/**
 * Sends confined file bytes with the AD-45 headers: the extension table's type, `nosniff`, a
 * sandbox CSP, `no-store`; `attachment` for types not shown inline or on `download=1`; for an
 * artifact also `X-Agent-Hub-Changed`. The one place these headers are set. With `still` (a
 * `core` device) the bytes stop as soon as the pairing is taken back.
 */
export function serveFile(
  reply: FastifyReply,
  file: Omit<ServedFile, "bytes" | "path"> & {
    bytes: Buffer | Readable;
    size?: number;
  } & ({ path: string } | { name: string }),
  options: { download: boolean; still?: (() => boolean) | undefined },
): FastifyReply {
  const { still } = options;
  let body = file.bytes;
  let size = file.size;
  if (still !== undefined) {
    if (!still()) {
      if (!Buffer.isBuffer(file.bytes)) file.bytes.destroy();
      throw revoked();
    }
    // A stream does not tell its length by itself.
    if (Buffer.isBuffer(file.bytes)) size = file.bytes.length;
    body = cutWhenRevoked(file.bytes, still);
  }
  reply
    .code(200)
    .header("content-type", file.mime.contentType)
    .header("x-content-type-options", "nosniff")
    .header("content-security-policy", "sandbox; default-src 'none'")
    .header("cache-control", "no-store");
  if (size !== undefined) reply.header("content-length", size);
  if (file.changed !== undefined) reply.header("x-agent-hub-changed", file.changed ? "1" : "0");
  if (options.download || !file.mime.inline) {
    reply.header(
      "content-disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent("name" in file ? file.name : basename(file.path))}`,
    );
  }
  return reply.send(body);
}

/** Ends when the client leaves before its answer is complete. */
export function leaving(reply: FastifyReply): AbortSignal {
  const gone = new AbortController();
  const left = () => {
    if (!reply.raw.writableFinished) gone.abort();
  };
  if (reply.raw.destroyed) left();
  else reply.raw.once("close", left);
  return gone.signal;
}

/** A file of another computer: the same headers as a local one, the bytes as they come. */
export function serveFar(
  request: FastifyRequest,
  reply: FastifyReply,
  file: FarFile,
  download: boolean,
): FastifyReply {
  // `HEAD`: Fastify would read the whole body to throw it away.
  if (request.method === "HEAD") {
    file.bytes.destroy();
    return serveFile(reply, { ...file, bytes: Readable.from([]) }, { download });
  }
  return serveFile(reply, file, { download });
}

/**
 * E02 story 6 (AD-45): `GET /api/v1/sessions/:sessionId/artifacts` (the session's artifact
 * index, newest first, re-checked), `GET /api/v1/artifacts/:artifactId/content` (the shared
 * file's current bytes) and `GET /api/v1/sessions/:sessionId/file?path=` (a file the
 * conversation mentions, nothing recorded). Bytes are read on request, confined to the
 * session's project root, and never kept. Another hub (FB-83 R6) reaches them for the sessions
 * it may see only (`core-files.ts`); a session of another computer is read from there
 * (`domain/machine-bytes.ts`).
 */
export function registerArtifactRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.get<{ Params: { sessionId: string } }>(
    "/api/v1/sessions/:sessionId/artifacts",
    { onRequest: requireToken(ctx) },
    async (request): Promise<ArtifactList> => {
      const { sessionId } = request.params;
      if (request.deviceRole === "core" && !(await coreSees(ctx, sessionId))) {
        throw toApiError(new ArtifactError("session_not_found"));
      }
      const far = ctx.machineFiles?.owner({ sessionId });
      if (far) return { items: (await ctx.machineFiles?.artifacts(far)) ?? [] };
      try {
        return { items: await ctx.artifacts.list(sessionId) };
      } catch (error) {
        throw toApiError(error);
      }
    },
  );

  app.get<{ Params: { artifactId: string }; Querystring: Record<string, unknown> }>(
    "/api/v1/artifacts/:artifactId/content",
    { onRequest: requireToken(ctx) },
    async (request, reply) => {
      const query = parseQuery(DownloadQuery, request.query);
      const { artifactId } = request.params;
      const core = request.deviceRole === "core";
      if (core) {
        const sessionId = ctx.artifacts.sessionOf(artifactId);
        if (sessionId === null || !(await coreSees(ctx, sessionId))) {
          throw toApiError(new ArtifactError("artifact_not_found"));
        }
      }
      // The other computer's ids say nothing about whose they are: the query does.
      const far = ctx.machineFiles?.owner({ sessionId: request.query.sessionId });
      if (far && ctx.machineFiles) {
        const file = await ctx.machineFiles.artifact(far, artifactId, leaving(reply));
        return serveFar(request, reply, file, query.download === "1");
      }
      let file: ServedFile;
      try {
        file = await ctx.artifacts.open(artifactId);
      } catch (error) {
        throw toApiError(core ? unseen(error, "artifact_not_found") : error);
      }
      return serveFile(reply, file, {
        download: query.download === "1",
        still: stillPaired(ctx, request),
      });
    },
  );

  app.get<{ Params: { sessionId: string }; Querystring: Record<string, unknown> }>(
    "/api/v1/sessions/:sessionId/file",
    { onRequest: requireToken(ctx) },
    async (request, reply) => {
      const query = parseQuery(FileQuery, request.query);
      const { sessionId } = request.params;
      const core = request.deviceRole === "core";
      if (core && !(await coreSees(ctx, sessionId))) {
        throw toApiError(new ArtifactError("session_not_found"));
      }
      const far = ctx.machineFiles?.owner({ sessionId });
      if (far && ctx.machineFiles) {
        const file = await ctx.machineFiles.file(far, query.path, leaving(reply));
        return serveFar(request, reply, file, query.download === "1");
      }
      let file: ServedFile;
      try {
        file = await ctx.artifacts.openFile(sessionId, query.path, { noNetworkPaths: core });
      } catch (error) {
        throw toApiError(core ? unseen(error, "file_not_found") : error);
      }
      return serveFile(reply, file, {
        download: query.download === "1",
        still: stillPaired(ctx, request),
      });
    },
  );
}
