/**
 * Calls typed from the contract's description of API v1: `ROUTES` for `request`, `COMMANDS` for
 * `command`. See `docs/interface/reference.md` of the hub for what each one does.
 */
import {
  COMMANDS,
  type CommandName,
  ConversationPage,
  ROUTES,
  type RouteKey,
  type RouteSpec,
} from "@agent-hub/contract";
import type { z } from "zod";
import { ApiError, NetworkError, send, sendCommand, type Transport } from "./client.ts";
import { type OnUnknown, readTolerant, type Schema } from "./tolerant.ts";
import { ConversationPageSchema } from "./tolerant-items.ts";

type Routes = typeof ROUTES;
type Commands = typeof COMMANDS;

/** Every route but the event socket, which `hub.start()` follows. */
export type RequestKey = Exclude<RouteKey, "GET /api/v1/events">;

type ParamsOf<K extends RequestKey> = Routes[K] extends { params: infer P extends z.ZodType }
  ? { params: z.input<P> }
  : unknown;
type QueryOf<K extends RequestKey> = Routes[K] extends { query: infer Q extends z.ZodType }
  ? { query?: z.input<Q> }
  : unknown;
type BodyOf<K extends RequestKey> = Routes[K] extends { raw: { request: string } }
  ? { body: BodyInit }
  : Routes[K] extends { body: infer B extends z.ZodType }
    ? { body: z.input<B> }
    : unknown;

export interface CallOptions {
  signal?: AbortSignal;
  /** Gives up (as a network failure) after this long; for a command, each attempt. */
  timeoutMs?: number;
}

/** What `hub.request` takes for the route `K`: its path values, query and body. */
export type RequestInput<K extends RequestKey> = CallOptions & {
  /** Request headers the route asks for (`headers` of `ROUTES`). */
  headers?: Readonly<Record<string, string>>;
} & ParamsOf<K> &
  QueryOf<K> &
  BodyOf<K>;

/** The second argument is needed only when the route has something required. */
export type RequestArgs<K extends RequestKey> =
  Record<never, never> extends RequestInput<K>
    ? [input?: RequestInput<K>]
    : [input: RequestInput<K>];

/**
 * What the route answers: its parsed body, the `Response` for a route that sends bytes, or
 * nothing.
 */
export type RouteResult<K extends RequestKey> = Routes[K] extends {
  result: infer R extends z.ZodType;
}
  ? z.output<R>
  : Routes[K] extends { raw: { response: string } }
    ? Response
    : undefined;

type WithoutId<T> = T extends unknown ? Omit<T, "commandId"> : never;

/** The body of a command without its `commandId`, which the library adds. */
export type CommandInput<N extends CommandName> = WithoutId<z.input<Commands[N]["body"]>>;

/** The 200 answer of a command: the whole envelope, `{commandId, status, result}`. */
export type CommandResult<N extends CommandName> = z.output<Commands[N]["accepted"]>;

export interface CommandOptions extends CallOptions {
  /** The id of an earlier attempt of the same command; absent: a new one. */
  commandId?: string;
}

export type CommandArgs<N extends CommandName> =
  Record<never, never> extends CommandInput<N>
    ? [input?: CommandInput<N>, options?: CommandOptions]
    : [input: CommandInput<N>, options?: CommandOptions];

/** What a call needs from the paired device. */
export interface Authed {
  authed<T>(call: (token: string) => Promise<T>): Promise<T>;
}

export interface CallContext extends Transport {
  auth: Authed;
  onUnknown?: OnUnknown | undefined;
}

interface LooseInput extends CallOptions {
  params?: Record<string, string>;
  query?: Record<string, string | undefined>;
  body?: unknown;
  headers?: Readonly<Record<string, string>>;
}

function pathOf(template: string, input: LooseInput): string {
  const path = template.replace(/:(\w+)/g, (_, name: string) => {
    const value = input.params?.[name];
    if (value === undefined) throw new TypeError(`${template} needs params.${name}`);
    return encodeURIComponent(value);
  });
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(input.query ?? {})) {
    if (value !== undefined) query.set(name, value);
  }
  return query.size > 0 ? `${path}?${query.toString()}` : path;
}

/** One route of `ROUTES`, signed in when it asks for a token. */
export async function callRoute<K extends RequestKey>(
  context: CallContext,
  key: K,
  input: object = {},
): Promise<RouteResult<K>> {
  const spec = (ROUTES as Record<string, RouteSpec>)[key];
  if (!spec) throw new TypeError(`no such route: ${key}`);
  const [method, template] = key.split(" ") as ["GET" | "POST" | "DELETE", string];
  const call = input as LooseInput;
  const path = pathOf(template, call);
  const raw = spec.raw?.request !== undefined;
  const body =
    call.body === undefined ? undefined : raw ? (call.body as BodyInit) : JSON.stringify(call.body);
  const run = async (token: string | undefined) => {
    const response = await send(path, {
      method,
      headers: {
        ...(body === undefined || raw ? {} : { "content-type": "application/json" }),
        ...call.headers,
      },
      ...(body === undefined ? {} : { body }),
      ...(token === undefined ? {} : { token }),
      ...(call.signal ? { signal: call.signal } : {}),
      ...(call.timeoutMs === undefined ? {} : { timeoutMs: call.timeoutMs }),
      ...(context.baseUrl === undefined ? {} : { baseUrl: context.baseUrl }),
      ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
    });
    if (spec.result === undefined) return spec.raw?.response ? response : undefined;
    const schema: Schema<unknown> =
      spec.result === ConversationPage ? ConversationPageSchema : spec.result;
    const json: unknown = await response.json().catch(() => undefined);
    return readTolerant(schema, json, context.onUnknown);
  };
  const result =
    spec.auth === "device" ? context.auth.authed((token) => run(token)) : run(undefined);
  return (await result) as RouteResult<K>;
}

/** The `commandId` of the command behind a failed `hub.command`; undefined when it has none. */
export function commandIdOf(error: unknown): string | undefined {
  const id = (error as { commandId?: unknown } | null | undefined)?.commandId;
  return typeof id === "string" ? id : undefined;
}

/**
 * `error` as the failure of this one command. Commands that waited for the same sign-in fail with
 * the same object, and each has to name its own id: hence a copy.
 */
function failureOf(error: unknown, commandId: string): unknown {
  if (commandIdOf(error) === commandId) return error;
  let own = error;
  if (error instanceof ApiError) {
    return new ApiError(error.status, error.code, error.message, commandId, error.details);
  }
  if (error instanceof NetworkError) own = new NetworkError(error.message);
  // The reason of an `AbortSignal`, which several commands may share too.
  else if (error instanceof DOMException) own = new DOMException(error.message, error.name);
  if (own instanceof Error && Object.isExtensible(own)) Object.assign(own, { commandId });
  return own;
}

/**
 * One command of `COMMANDS` under `commandId`. A lost connection sends it again, the same id, at
 * most twice; any failure carries the id.
 */
export async function callCommand<N extends CommandName>(
  context: CallContext,
  name: N,
  input: object,
  options: CommandOptions & { commandId: string },
): Promise<CommandResult<N>> {
  const spec = COMMANDS[name];
  if (!spec) throw new TypeError(`no such command: ${name}`);
  try {
    const answer = await context.auth.authed((token) =>
      sendCommand<unknown>(name, input as Record<string, unknown>, {
        token,
        schema: spec.accepted as Schema<unknown>,
        commandId: options.commandId,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(context.baseUrl === undefined ? {} : { baseUrl: context.baseUrl }),
        ...(context.fetch === undefined ? {} : { fetch: context.fetch }),
        ...(context.onUnknown === undefined ? {} : { onUnknown: context.onUnknown }),
      }),
    );
    return answer as CommandResult<N>;
  } catch (error) {
    throw failureOf(error, options.commandId);
  }
}
