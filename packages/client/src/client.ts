import { CommandRejected, ErrorEnvelope } from "@agent-hub/contract";
import { ulid } from "ulid";
import { type OnUnknown, readTolerant, type Schema } from "./tolerant.ts";

export type { Schema } from "./tolerant.ts";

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
  /** The command that may have reached the core (set by `hub.command`). */
  commandId?: string;
  constructor(message: string) {
    super(message);
    this.name = "NetworkError";
  }
}

/** Refusals of a repeat whose earlier attempt lost its answer: that attempt may have run. */
const lostBefore = new WeakMap<ApiError, NetworkError>();

/** The lost connection behind a refused repeat (see `sendCommand`); undefined when none was. */
export function lostAnswer(error: unknown): NetworkError | undefined {
  return error instanceof ApiError ? lostBefore.get(error) : undefined;
}

/** Where the core is and what carries the request; both default to the page's own. */
export interface Transport {
  /** The hub's address, e.g. `http://127.0.0.1:47800`; empty or absent: the page's own. */
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

export interface RequestOptions<T> extends Transport {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  token?: string;
  schema: Schema<T>;
  signal?: AbortSignal;
  /** Gives up (as a network failure) after this long; default: the browser's own limit. */
  timeoutMs?: number;
  /** Told when the answer holds a value this library does not know. */
  onUnknown?: OnUnknown;
}

/** What `send` needs of a request: everything but how to read the answer. */
export interface SendOptions extends Transport {
  method?: "GET" | "POST" | "DELETE";
  headers?: Readonly<Record<string, string>>;
  body?: BodyInit;
  token?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * One request; a failure to get any answer is a `NetworkError`, an error answer an `ApiError`.
 */
export async function send(path: string, options: SendOptions): Promise<Response> {
  const headers: Record<string, string> = { accept: "application/json", ...options.headers };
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
    const carry = options.fetch ?? fetch;
    response = await carry(`${options.baseUrl ?? ""}${path}`, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers,
      ...(options.body === undefined ? {} : { body: options.body }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new NetworkError("The core is not reachable.");
  }
  if (!response.ok) throw toApiError(response.status, await readJson(response));
  return response;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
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

/** One JSON request to the core; the answer is read with `schema` or thrown as `ApiError`. */
export async function requestJson<T>(path: string, options: RequestOptions<T>): Promise<T> {
  const { body, schema, onUnknown, ...rest } = options;
  const response = await send(path, {
    ...rest,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
  return readTolerant(schema, await readJson(response), onUnknown);
}

/** A new `cmd_<ULID>`, the id of one command. */
export function newCommandId(): string {
  return `cmd_${ulid()}`;
}

/** How often a command is re-sent, with the same `commandId`, after a network failure. */
export const COMMAND_RETRIES = 2;

/**
 * `POST /api/v1/commands/<name>` with a fresh `cmd_<ULID>`. A network failure re-sends the
 * same id, so the core answers a repeat with the first result instead of acting twice. When a
 * repeat is refused before the core looked at the command (too many requests, no sign-in), the
 * lost connection is the error: the first attempt may have run.
 */
export async function sendCommand<T>(
  name: string,
  body: Record<string, unknown>,
  options: Transport & {
    token: string;
    schema: Schema<T>;
    commandId?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    onUnknown?: OnUnknown;
  },
): Promise<T> {
  const commandId = options.commandId ?? newCommandId();
  let lost: NetworkError | null = null;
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
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.onUnknown === undefined ? {} : { onUnknown: options.onUnknown }),
      });
    } catch (error) {
      if (error instanceof NetworkError) {
        if (attempt >= COMMAND_RETRIES) throw error;
        lost = error;
        continue;
      }
      // A refusal that names a command is about the command itself.
      if (lost && error instanceof ApiError && error.commandId === undefined) {
        // `authed` signs in again on a 401 and repeats the command.
        if (error.status !== 401) throw lost;
        lostBefore.set(error, lost);
      }
      throw error;
    }
  }
}
