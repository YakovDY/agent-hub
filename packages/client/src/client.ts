import { CommandRejected, ErrorEnvelope } from "@agent-hub/contract";
import { ulid } from "ulid";

/** Anything with zod's `parse`: every response goes through the contract (INV-1). */
export interface Schema<T> {
  parse(value: unknown): T;
}

/** The core answered with an error envelope or a rejected command. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly commandId: string | undefined;
  /** The error body's `details` (e.g. `launch_failed`'s `stage`), when the core sent any. */
  readonly details: Record<string, unknown> | undefined;
  constructor(
    status: number,
    code: string,
    message: string,
    commandId?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.commandId = commandId;
    this.details = details;
  }
}

/** The request never got an answer (core down, connection dropped). */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkError";
  }
}

/** Where the core is and what carries the request; both default to the page's own. */
export interface Transport {
  /** The hub's address, e.g. `http://127.0.0.1:47800`; empty or absent: the page's own. */
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

export interface RequestOptions<T> extends Transport {
  method?: "GET" | "POST";
  body?: unknown;
  token?: string;
  schema: Schema<T>;
  signal?: AbortSignal;
  /** Gives up (as a network failure) after this long; default: the browser's own limit. */
  timeoutMs?: number;
}

/** An error answer (envelope or rejected command) as an `ApiError`. */
export function toApiError(status: number, json: unknown): ApiError {
  const rejected = CommandRejected.safeParse(json);
  if (rejected.success) {
    const { error, commandId } = rejected.data;
    return new ApiError(status, error.code, error.message, commandId, error.details);
  }
  const envelope = ErrorEnvelope.safeParse(json);
  if (envelope.success) {
    const { error } = envelope.data;
    return new ApiError(status, error.code, error.message, undefined, error.details);
  }
  return new ApiError(status, "unknown", `The core answered ${status}.`);
}

/** One JSON request to the core; the answer is parsed with `schema` or thrown as `ApiError`. */
export async function requestJson<T>(path: string, options: RequestOptions<T>): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  let response: Response;
  const timeout =
    options.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs);
  const signal =
    options.signal && timeout
      ? AbortSignal.any([options.signal, timeout])
      : (options.signal ?? timeout);
  try {
    // Called bare: the browser's `fetch` refuses any other `this`.
    const send = options.fetch ?? fetch;
    response = await send(`${options.baseUrl ?? ""}${path}`, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new NetworkError("The core is not reachable.");
  }
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  if (!response.ok) throw toApiError(response.status, json);
  return options.schema.parse(json);
}

/** A new `cmd_<ULID>`, the id of one command. */
export function newCommandId(): string {
  return `cmd_${ulid()}`;
}

/** How often a command is re-sent, with the same `commandId`, after a network failure. */
export const COMMAND_RETRIES = 2;

/**
 * `POST /api/v1/commands/<name>` with a fresh `cmd_<ULID>`. A network failure re-sends the
 * same id, so the core answers a repeat with the first result instead of acting twice.
 */
export async function sendCommand<T>(
  name: string,
  body: Record<string, unknown>,
  options: Transport & {
    token: string;
    schema: Schema<T>;
    commandId?: string;
    timeoutMs?: number;
  },
): Promise<T> {
  const commandId = options.commandId ?? newCommandId();
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestJson(`/api/v1/commands/${name}`, {
        method: "POST",
        body: { ...body, commandId },
        token: options.token,
        schema: options.schema,
        ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      });
    } catch (error) {
      if (!(error instanceof NetworkError) || attempt >= COMMAND_RETRIES) throw error;
    }
  }
}
