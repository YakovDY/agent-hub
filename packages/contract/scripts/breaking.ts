/** Non-additive changes of the described API, between two `openapi.json` documents. */
import { compareSchema } from "./contract-check.ts";
import { isObject, type Json } from "./openapi.ts";

/** Who may call, from the fewest to the most; a move down takes something away. */
const ACCESS_RANK: Readonly<Record<string, number>> = {
  person: 0,
  "core:projects": 1,
  "core:gateway": 1,
  core: 2,
  public: 3,
};
const PREFIX = "#/components/schemas/";

/** The schema with every `$ref` replaced by what it names. */
function deref(node: unknown, components: Json, seen: ReadonlySet<string> = new Set()): unknown {
  if (Array.isArray(node)) return node.map((item) => deref(item, components, seen));
  if (!isObject(node)) return node;
  const { $ref, ...rest } = node;
  const own = Object.fromEntries(
    Object.entries(rest).map(([key, value]) => [key, deref(value, components, seen)]),
  );
  if (typeof $ref !== "string") return own;
  const name = $ref.slice(PREFIX.length);
  if (seen.has(name)) return own;
  const target = deref(components[name], components, new Set([...seen, name]));
  return { ...(target as Json), ...own };
}

/** In a request anything newly required refuses clients that worked, a new field included. */
function newlyRequired(before: unknown, after: unknown, path: string, out: string[]): void {
  if (!isObject(before) || !isObject(after)) return;
  const old = new Set((before.required as string[] | undefined) ?? []);
  const known = isObject(before.properties) ? before.properties : {};
  for (const key of (after.required as string[] | undefined) ?? []) {
    // A known field is reported by the schema comparison.
    if (!old.has(key) && !(key in known)) out.push(`${path}.${key}: property newly required`);
  }
  for (const [key, value] of Object.entries(known)) {
    newlyRequired(value, (after.properties as Json | undefined)?.[key], `${path}.${key}`, out);
  }
}

function jsonSchema(holder: unknown): unknown {
  const content = isObject(holder) ? (holder.content as Json | undefined) : undefined;
  return (content?.["application/json"] as Json | undefined)?.schema;
}

function narrowed(before: unknown, after: unknown): boolean {
  if (before === after) return false;
  // Between the two rights some hub loses it, too.
  return (ACCESS_RANK[String(after)] ?? -1) <= (ACCESS_RANK[String(before)] ?? -1);
}

function removedKeys(before: unknown, after: unknown, what: string, out: string[]): void {
  for (const key of Object.keys((before as Json | undefined) ?? {})) {
    if (!(key in ((after as Json | undefined) ?? {}))) out.push(`${what} ${key}: removed`);
  }
}

export function findRemovedApi(before: unknown, after: Json): string[] {
  const out: string[] = [];
  if (!isObject(before) || !isObject(before.paths)) return ["(root): no `paths` in the old file"];
  const componentsOf = (document: Json) =>
    ((document.components as Json | undefined)?.schemas ?? {}) as Json;
  const oldParts = componentsOf(before);
  const newParts = componentsOf(after);
  const compare = (a: unknown, b: unknown, path: string, request = false) => {
    if (a === undefined) return;
    const left = deref(a, oldParts);
    const right = deref(b, newParts);
    if (right === undefined) out.push(`${path}: schema removed`);
    compareSchema(left, right, path, out);
    if (request) newlyRequired(left, right, path, out);
  };

  for (const [path, item] of Object.entries(before.paths as Record<string, Json>)) {
    for (const [method, operation] of Object.entries(item as Record<string, Json>)) {
      const name = `${method.toUpperCase()} ${path}`;
      const next = ((after.paths as Json)[path] as Json | undefined)?.[method] as Json | undefined;
      if (!next) {
        out.push(`${name}: removed`);
        continue;
      }
      if (narrowed(operation["x-access"], next["x-access"])) {
        out.push(`${name}: access narrowed to ${String(next["x-access"])}`);
      }
      const parameter = (it: Json) => `${String(it.in)} ${String(it.name)}`;
      const now = new Map(((next.parameters ?? []) as Json[]).map((it) => [parameter(it), it]));
      const then = new Map(
        ((operation.parameters ?? []) as Json[]).map((it) => [parameter(it), it]),
      );
      for (const key of then.keys()) if (!now.has(key)) out.push(`${name} ${key}: removed`);
      for (const [key, it] of now) {
        if (it.required && !then.get(key)?.required) out.push(`${name} ${key}: newly required`);
      }
      const oldBody = operation.requestBody as Json | undefined;
      const newBody = next.requestBody as Json | undefined;
      if (!oldBody && newBody?.required) out.push(`${name}: a request body is newly required`);
      compare(jsonSchema(oldBody), jsonSchema(newBody), `${name} body`, true);
      for (const [status, response] of Object.entries(operation.responses as Json)) {
        if (Number(status) >= 300) continue;
        const answer = (next.responses as Json)[status];
        if (!answer) out.push(`${name} ${status}: removed`);
        else compare(jsonSchema(response), jsonSchema(answer), `${name} ${status}`);
      }
    }
  }

  const events = (document: Json) => (document["x-agent-hub-events"] ?? {}) as Record<string, Json>;
  removedKeys(events(before), events(after), "event", out);
  for (const [type, event] of Object.entries(events(before))) {
    const next = events(after)[type];
    if (!next) continue;
    if (narrowed(event.access, next.access)) out.push(`event ${type}: access narrowed`);
    compare(event.data, next.data, `event ${type}`);
  }

  const socket = (document: Json) => (document["x-agent-hub-socket"] ?? {}) as Json;
  removedKeys(socket(before).frames, socket(after).frames, "frame", out);
  removedKeys(socket(before).closeCodes, socket(after).closeCodes, "close code", out);
  for (const [name, frame] of Object.entries((socket(before).frames ?? {}) as Json)) {
    const next = (socket(after).frames as Json | undefined)?.[name] as Json | undefined;
    if (next) {
      const { from, schema } = frame as Json;
      compare(schema, next.schema, `frame ${name}`, from === "client");
    }
  }

  const codes = new Set((after["x-agent-hub-error-codes"] ?? []) as string[]);
  for (const code of (before["x-agent-hub-error-codes"] ?? []) as string[]) {
    if (!codes.has(code)) out.push(`error code ${code}: removed`);
  }
  return out;
}
