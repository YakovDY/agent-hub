import { ErrorCodes } from "@agent-hub/contract";
import type { FastifyRequest } from "fastify";
import type { TokenBucket } from "./auth/rate-limit.ts";
import type { TokenStore } from "./auth/tokens.ts";
import { ApiError } from "./errors.ts";

declare module "fastify" {
  interface FastifyRequest {
    /** The paired device behind the bearer token, set on token routes. */
    deviceId: string | null;
  }
}

const BEARER = /^Bearer\s+(\S+)\s*$/i;

/**
 * Route-level `onRequest` for token routes: runs before body parsing. No header or an
 * unknown token is 401 `unauthenticated`; a known expired one is 401 `token_expired`.
 */
export function requireToken(tokens: TokenStore) {
  return async (request: FastifyRequest): Promise<void> => {
    const match = BEARER.exec(String(request.headers.authorization ?? ""));
    if (!match?.[1]) {
      throw new ApiError(401, ErrorCodes.unauthenticated, "A device token is required.");
    }
    const check = tokens.check(match[1]);
    if (!check.ok) {
      throw new ApiError(
        401,
        check.error,
        check.error === ErrorCodes.tokenExpired ? "Token expired." : "Unknown token.",
      );
    }
    request.deviceId = check.deviceId;
  };
}

/** Route-level `onRequest`: one token from the bucket per request, else 429 `rate_limited`. */
export function rateLimited(bucket: TokenBucket) {
  return async (): Promise<void> => {
    if (!bucket.take()) {
      throw new ApiError(429, ErrorCodes.rateLimited, "Too many requests; try again later.");
    }
  };
}

/** Parses a body with a zod schema; failure is 400 `bad_request` (no details echoed). */
export function parseBody<T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  body: unknown,
): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new ApiError(400, ErrorCodes.badRequest, "Invalid request body.");
  return result.data;
}
