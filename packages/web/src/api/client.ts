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
  constructor(status: number, code: string, message: string, commandId?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.commandId = commandId;
  }
}

/** The request never got an answer (core down, connection dropped). */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkError";
  }
}

export interface RequestOptions<T> {
  method?: "GET" | "POST";
  body?: unknown;
  token?: string;
  schema: Schema<T>;
  signal?: AbortSignal;
}

function toApiError(status: number, json: unknown): ApiError {
  const rejected = CommandRejected.safeParse(json);
  if (rejected.success) {
    const { error, commandId } = rejected.data;
    return new ApiError(status, error.code, error.message, commandId);
  }
  const envelope = ErrorEnvelope.safeParse(json);
  if (envelope.success) {
    return new ApiError(status, envelope.data.error.code, envelope.data.error.message);
  }
  return new ApiError(status, "unknown", `The core answered ${status}.`);
}

/** One JSON request to the core; the answer is parsed with `schema` or thrown as `ApiError`. */
export async function requestJson<T>(path: string, options: RequestOptions<T>): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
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
  options: { token: string; schema: Schema<T>; commandId?: string },
): Promise<T> {
  const commandId = options.commandId ?? newCommandId();
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestJson(`/api/v1/commands/${name}`, {
        method: "POST",
        body: { ...body, commandId },
        token: options.token,
        schema: options.schema,
      });
    } catch (error) {
      if (!(error instanceof NetworkError) || attempt >= COMMAND_RETRIES) throw error;
    }
  }
}
