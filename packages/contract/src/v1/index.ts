import { ErrorBody, ErrorEnvelope } from "./errors.ts";
import { Meta } from "./meta.ts";

export { ErrorBody, type ErrorCode, ErrorCodes, ErrorEnvelope } from "./errors.ts";
export { Epoch, Meta } from "./meta.ts";

/** API version served under `/api/v1` and reported by `GET /api/meta`. */
export const API_VERSION = 1;

/**
 * Every named v1 schema. `schema/v1.json` is generated from this map, and
 * `contract:check` rejects any non-additive change to it.
 */
export const v1Schemas = {
  Meta,
  ErrorBody,
  ErrorEnvelope,
};
