import { z } from "zod";

/**
 * Error codes the core sends in E01. The list is closed per endpoint but open on the
 * wire: clients treat an unknown code as a generic error.
 */
export const ErrorCodes = {
  badRequest: "bad_request",
  notFound: "not_found",
  hostNotAllowed: "host_not_allowed",
  rateLimited: "rate_limited",
  internal: "internal",
} as const;
export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

export const ErrorBody = z.object({
  code: z.string(),
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

/** Every non-command error: `{error: {code, message, details?}}`. */
export const ErrorEnvelope = z.object({
  error: ErrorBody,
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;
