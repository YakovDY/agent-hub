/** `schema/openapi.json` (OpenAPI 3.1) from the tables of `src/v1/routes.ts`. */
import { z } from "zod";
import { createDocument } from "zod-openapi";
import {
  API_VERSION,
  AuthFrame,
  COMMANDS,
  CommandRejected,
  declaredErrors,
  ErrorCodes,
  ErrorEnvelope,
  EVENTS,
  ReadyFrame,
  ResyncFrame,
  ROUTES,
  type RouteSpec,
  SOCKET,
  TOPICS,
  v1Schemas,
} from "../src/index.ts";
import { FIELD_NOTES } from "./field-notes.ts";

export type Json = { [key: string]: unknown };

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every named schema once: an object exported under two names keeps the first. */
function namedSchemas(): Map<z.ZodType, string> {
  const extra = {
    AuthFrame,
    ReadyFrame,
    ResyncFrame,
    PingFrame: SOCKET.frames["client.ping"].schema,
    PongFrame: SOCKET.frames["client.pong"].schema,
  };
  const names = new Map<z.ZodType, string>();
  for (const [name, schema] of Object.entries({ ...v1Schemas, ...extra })) {
    if (!names.has(schema as z.ZodType)) names.set(schema as z.ZodType, name);
  }
  return names;
}

export function openApiPath(path: string): string {
  return path.replace(/:([A-Za-z]+)/g, "{$1}");
}

const json = (schema: unknown, example?: unknown) => ({
  "application/json": example === undefined ? { schema } : { schema, example },
});

const bytes = { "application/octet-stream": { schema: { type: "string", format: "binary" } } };

function firstSentence(summary: string): string {
  return /^.*?[.?!](?=\s|$)/.exec(summary)?.[0] ?? summary;
}

function errorResponses(errors: Map<number, Set<string>>, schema: z.ZodType): Json {
  const responses: Json = {};
  for (const [status, codes] of errors) {
    const list = [...codes].sort();
    responses[String(status)] = {
      description: `Error: ${list.join(", ")}.`,
      content: json(schema),
      "x-error-codes": list,
    };
  }
  return responses;
}

/** A command's failure is the rejected command, or the plain envelope when it never got that far. */
const CommandFailure = z.union([CommandRejected, ErrorEnvelope]);

const EXAMPLE_COMMAND_ID = "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5";

export function exampleBody(example: Readonly<Record<string, unknown>>): Json {
  return { commandId: EXAMPLE_COMMAND_ID, ...example };
}

function routeOperation(key: string, route: RouteSpec): [string, string, Json] {
  const [method = "", path = ""] = key.split(" ");
  const success: Json = { description: route.status === 101 ? "Switching protocols." : "Success." };
  if (route.result) success.content = json(route.result);
  else if (route.raw?.response && route.status !== 101) success.content = bytes;
  if (route.raw?.response) success.description = route.raw.response;
  const operation: Json = {
    operationId: key,
    tags: [TOPICS[route.topic]],
    summary: firstSentence(route.summary),
    description: route.summary,
    security: route.auth === "device" ? [{ deviceToken: [] }] : [],
    "x-access": route.access,
    ...(route.feature ? { "x-feature": route.feature } : {}),
    responses: {
      [String(route.status ?? 200)]: success,
      ...errorResponses(declaredErrors(route, "route"), ErrorEnvelope),
    },
  };
  const params: Json = {};
  if (route.params) params.path = route.params;
  if (route.query) params.query = route.query;
  if (route.headers) {
    // `content-length` is the transport's; OpenAPI describes it by the body.
    const headers = Object.entries(route.headers).filter(([name]) => name !== "content-length");
    params.header = z.object(
      Object.fromEntries(headers.map(([name, about]) => [name, z.string().describe(about)])),
    );
  }
  if (Object.keys(params).length > 0) operation.requestParams = params;
  if (route.body) operation.requestBody = { required: true, content: json(route.body) };
  else if (route.raw?.request) {
    operation.requestBody = { required: true, description: route.raw.request, content: bytes };
  }
  return [method.toLowerCase(), openApiPath(path), operation];
}

/** The schema a `$ref` or a nullable or array wrapper leads to. */
function inner(node: unknown, components: Json): Json | null {
  if (!isObject(node)) return null;
  if (typeof node.$ref === "string") {
    return inner(components[node.$ref.replace("#/components/schemas/", "")], components);
  }
  if (isObject(node.properties)) return node;
  if (node.items !== undefined) return inner(node.items, components);
  for (const keyword of ["anyOf", "oneOf", "allOf"]) {
    for (const branch of (node[keyword] as unknown[] | undefined) ?? []) {
      const found = inner(branch, components);
      if (found) return found;
    }
  }
  return null;
}

/** Puts the field notes on the schemas; returns the keys that name nothing. */
export function applyNotes(
  notes: Readonly<Record<string, string>>,
  components: Json,
  bodies: Json,
): string[] {
  const unknown: string[] = [];
  for (const [key, note] of Object.entries(notes)) {
    const command = Object.keys(bodies).find((name) => key.startsWith(`${name}.`));
    const [root = "", ...fields] = command
      ? [command, ...key.slice(command.length + 1).split(".")]
      : key.split(".");
    let node = (command ? bodies[command] : components[root]) as unknown;
    for (const field of fields) {
      const object = inner(node, components);
      node = object && (object.properties as Json)[field];
    }
    if (!isObject(node)) {
      unknown.push(key);
    } else if (fields.length > 0 && typeof node.$ref === "string") {
      // Beside a `$ref` a description speaks of this use only (allowed in 3.1).
      node.description = note;
    } else {
      node.description = note;
    }
  }
  return unknown;
}

/**
 * A schema with defaults renders twice, `X` as it is accepted and `XOutput` as it is sent. When
 * nothing points at `X`, the sent form is the only one in use and takes the name.
 */
function keepOutputForms(document: Json, components: Json): void {
  const walk = (node: unknown, visit: (node: Json) => void): void => {
    if (Array.isArray(node)) for (const item of node) walk(item, visit);
    else if (isObject(node)) {
      visit(node);
      for (const value of Object.values(node)) walk(value, visit);
    }
  };
  // A rename drops the old component and its pointers, which can free another: until none.
  for (let found = true; found; ) {
    found = false;
    const used = new Set<string>();
    walk(document, (node) => {
      if (typeof node.$ref === "string") used.add(node.$ref);
    });
    const renamed = new Map<string, string>();
    for (const name of Object.keys(components)) {
      const plain = name.replace(/Output$/, "");
      if (plain === name || !(plain in components)) continue;
      if (used.has(`#/components/schemas/${plain}`)) continue;
      components[plain] = components[name];
      delete components[name];
      renamed.set(`#/components/schemas/${name}`, `#/components/schemas/${plain}`);
      found = true;
    }
    walk(document, (node) => {
      if (typeof node.$ref === "string") node.$ref = renamed.get(node.$ref) ?? node.$ref;
    });
  }
}

export function generateOpenApi(): { document: Json; unknownNotes: string[] } {
  const names = namedSchemas();
  const paths: Record<string, Json> = {};
  const add = (method: string, path: string, operation: Json) => {
    paths[path] = { ...paths[path], [method]: operation };
  };
  for (const [key, route] of Object.entries(ROUTES)) add(...routeOperation(key, route));
  for (const [name, command] of Object.entries(COMMANDS)) {
    add("post", `/api/v1/commands/${name}`, {
      operationId: name,
      tags: [TOPICS[command.topic]],
      summary: firstSentence(command.summary),
      description: command.summary,
      security: [{ deviceToken: [] }],
      "x-access": command.access,
      "x-command": name,
      requestBody: {
        required: true,
        content: json(command.body, exampleBody(command.example)),
      },
      responses: {
        200: { description: "Accepted.", content: json(command.accepted) },
        ...errorResponses(declaredErrors(command, "command"), CommandFailure),
      },
    });
  }

  // The event and frame schemas are not part of any operation: they are only components.
  const schemas = Object.fromEntries([...names].map(([schema, name]) => [name, schema]));
  const document = createDocument(
    {
      openapi: "3.1.0",
      info: {
        title: "agent-hub API",
        version: String(API_VERSION),
        description:
          "Generated from packages/contract by `npm run contract:check`. Do not edit. Inside v1 only additions are made: expect new fields, values and error codes, and ignore what you do not know.",
      },
      paths: paths as never,
      components: {
        schemas,
        securitySchemes: {
          deviceToken: {
            type: "http",
            scheme: "bearer",
            description: "From `POST /api/v1/auth/token`.",
          },
        },
      },
    },
    {
      override: ({ jsonSchema }) => {
        // Unknown fields are allowed: an answer may gain one in any version.
        if (jsonSchema.additionalProperties === false) delete jsonSchema.additionalProperties;
        // zod's bounds of a whole number say nothing to a reader.
        if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum;
        if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
      },
    },
  ) as unknown as Json;

  const components = (document.components as Json).schemas as Json;
  keepOutputForms(document, components);
  const ref = (schema: z.ZodType) => {
    const name = names.get(schema);
    if (name === undefined || !(name in components)) {
      throw new Error(`a schema of an event or frame has no name: ${String(name)}`);
    }
    return { $ref: `#/components/schemas/${name}` };
  };
  document["x-agent-hub-events"] = Object.fromEntries(
    Object.entries(EVENTS).map(([type, event]) => [
      type,
      {
        summary: event.summary,
        topic: TOPICS[event.topic],
        access: event.access,
        data: ref(event.data),
      },
    ]),
  );
  document["x-agent-hub-socket"] = {
    path: SOCKET.path,
    summary: SOCKET.summary,
    frames: Object.fromEntries(
      Object.entries(SOCKET.frames).map(([name, frame]) => [
        name,
        { from: frame.from, summary: frame.summary, schema: ref(frame.schema) },
      ]),
    ),
    closeCodes: SOCKET.closeCodes,
    limits: SOCKET.limits,
  };
  document["x-agent-hub-error-codes"] = Object.values(ErrorCodes).sort();

  const bodies: Json = {};
  for (const [path, item] of Object.entries(document.paths as Record<string, Json>)) {
    const post = item.post as Json | undefined;
    const name = post?.["x-command"];
    if (typeof name !== "string" || !path.startsWith("/api/v1/commands/")) continue;
    const content = ((post as Json).requestBody as Json).content as Record<string, Json>;
    bodies[name] = content["application/json"]?.schema;
  }
  const unknownNotes = applyNotes(FIELD_NOTES, components, bodies);
  return { document, unknownNotes };
}

export function serializeOpenApi(document: Json): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}
