import { type ErrorCode, ErrorCodes, type ErrorEnvelope } from "@agent-hub/contract";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Logger } from "../log.ts";

/** An error a handler throws on purpose: it becomes the contract's error envelope. */
export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;
  /** An op answered as timed out whose real answer may still come (never sent to a client). */
  late?: Promise<unknown>;
  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function envelope(
  code: ErrorCode | string,
  message: string,
  details?: Record<string, unknown>,
): ErrorEnvelope {
  return { error: details ? { code, message, details } : { code, message } };
}

export function isApiPath(url: string): boolean {
  const path = url.split("?", 1)[0] ?? "";
  return path === "/api" || path.startsWith("/api/");
}

function sendError(reply: FastifyReply, error: ApiError): FastifyReply {
  return reply
    .code(error.statusCode)
    .type("application/json; charset=utf-8")
    .send(envelope(error.code, error.message, error.details));
}

/**
 * Maps every failure to `{error: {code, message, details?}}`: our `ApiError` as given,
 * any other 4xx (oversized body, bad JSON, wrong content type) to 400 `bad_request`,
 * everything else to 500 `internal`.
 */
export function installErrorHandling(app: FastifyInstance, log: Logger): void {
  app.setErrorHandler((error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    if (error instanceof ApiError) return sendError(reply, error);
    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      log.info("request_rejected", {
        route: request.routeOptions.url ?? "unknown",
        status,
        code: error.code ?? "unknown",
      });
      return sendError(reply, new ApiError(400, ErrorCodes.badRequest, "Bad request."));
    }
    log.error("request_failed", {
      route: request.routeOptions.url ?? "unknown",
      code: error.code ?? "unknown",
    });
    return sendError(reply, new ApiError(500, ErrorCodes.internal, "Internal error."));
  });
}
