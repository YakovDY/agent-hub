/**
 * Compares what the core answers and publishes with the description of the API in the contract
 * (`routes.ts`). `createTestApi` and the socket helpers feed it, so every API test checks it:
 * a difference fails the test that caused it. With `CONTRACT_LEDGER` set to a folder it also
 * notes which routes, commands and errors were seen (`npm run contract:routes`).
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import {
  COMMANDS,
  type CommandName,
  CommandRejected,
  declaredErrors,
  ErrorEnvelope,
  EVENTS,
  EventEnvelope,
  type EventType,
  GATEWAY_ROAD,
  ROUTES,
  type RouteKey,
  type RouteSpec,
  SOCKET,
} from "@agent-hub/contract";
import { afterEach } from "vitest";
import type { ApiAnswer } from "../../src/api/server.ts";

const violations: string[] = [];

afterEach(() => {
  const found = [...new Set(violations.splice(0))];
  if (found.length > 0) {
    throw new Error(
      `the core differs from packages/contract/src/v1/routes.ts:\n  ${found.join("\n  ")}`,
    );
  }
});

/** Takes what was found so far, for the test of this check itself. */
export function takeViolations(): string[] {
  return violations.splice(0);
}

const seen = new Set<string>();

function note(line: string): void {
  const dir = process.env.CONTRACT_LEDGER;
  if (!dir || seen.has(line)) return;
  seen.add(line);
  appendFileSync(join(dir, `${process.pid}.log`), `${line}\n`);
}

/**
 * Paths of `sent` that the parsed value lacks or holds differently: a field nobody declared, or
 * a value the schema silently replaced. Fields the parsing adds (defaults) are fine.
 */
export function undeclared(sent: unknown, parsed: unknown, path = "$"): string[] {
  if (Array.isArray(sent)) {
    const list = Array.isArray(parsed) ? parsed : [];
    return sent.flatMap((item, index) => undeclared(item, list[index], `${path}[${index}]`));
  }
  if (sent !== null && typeof sent === "object") {
    if (parsed === null || typeof parsed !== "object") return [`${path}: replaced`];
    return Object.entries(sent).flatMap(([key, value]) =>
      Object.hasOwn(parsed, key)
        ? undeclared(value, (parsed as Record<string, unknown>)[key], `${path}.${key}`)
        : [`${path}.${key}: undeclared field`],
    );
  }
  return Object.is(sent, parsed) ? [] : [`${path}: replaced`];
}

interface Schema {
  safeParse(value: unknown): {
    success: boolean;
    data?: unknown;
    error?: { issues: { path: PropertyKey[]; code: string; message: string }[] };
  };
}

/** Why `value` is not what `schema` describes; nothing when it is. */
function misfit(schema: Schema, value: unknown): string[] {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return (parsed.error?.issues ?? []).map(
      (issue) => `$.${issue.path.map(String).join(".")}: ${issue.code} (${issue.message})`,
    );
  }
  return undeclared(value, parsed.data);
}

function jsonOf(payload: unknown): unknown {
  return typeof payload === "string" && payload !== "" ? JSON.parse(payload) : undefined;
}

function answerProblems(answer: ApiAnswer): string[] {
  const { method, route, status, payload } = answer;
  // An unrouted request has no description; HEAD is its GET without the body.
  // `/api/test-…` routes are added by a test itself.
  if (!route?.startsWith("/api/") || route.startsWith("/api/test-") || method === "HEAD") return [];
  // The road's answers are the far computer's (FB-116); its own refusals are in `GATEWAY_ROAD`.
  if (route === GATEWAY_ROAD.path) return [];
  const name = /^\/api\/v1\/commands\/(.+)$/.exec(route)?.[1];
  const command = name === undefined ? undefined : COMMANDS[name as CommandName];
  const key = `${method} ${route}`;
  const entry: RouteSpec | undefined = ROUTES[key as RouteKey];
  const described = command ?? entry;
  if (!described) return [`${key}: the route is not described`];
  const label = command ? `command ${name}` : key;
  const at = (problems: string[], what: string) => problems.map((it) => `${label} ${what} ${it}`);

  if (status < 400) {
    const expected = command ? 200 : (entry?.status ?? 200);
    if (status !== expected) return [`${label}: status ${status} is not described`];
    note(command ? `command ${name}` : `route ${key}`);
    const problems: string[] = [];
    const result = command ? command.accepted : entry?.result;
    if (result) problems.push(...at(misfit(result, jsonOf(payload)), `answer`));
    else if (!entry?.raw && payload) problems.push(`${label}: an empty answer is described`);
    // What the core took must be what the description tells a client to send.
    const body = command ? command.body : entry?.body;
    if (body) problems.push(...at(misfit(body, answer.body).filter(wrong), "accepted body"));
    if (entry?.query) {
      problems.push(...at(misfit(entry.query, answer.query ?? {}).filter(wrong), "accepted query"));
    }
    return problems;
  }

  const sent = jsonOf(payload) as { status?: unknown } | undefined;
  const rejected = sent?.status === "rejected";
  const schema = rejected ? CommandRejected : ErrorEnvelope;
  const problems = at(misfit(schema, sent), `error ${status}`);
  if (problems.length > 0) return problems;
  const { code } = (sent as { error: { code: string } }).error;
  const declared = command
    ? declaredErrors(command, "command")
    : declaredErrors(entry as RouteSpec, "route");
  note(`error ${command ? name : key} ${status} ${code}`);
  return declared.get(status)?.has(code as never)
    ? []
    : [`${label}: error ${status} ${code} is not described`];
}

/** Of a request only a misfit matters: a client may send more than the core reads. */
function wrong(problem: string): boolean {
  return !problem.endsWith(": undeclared field");
}

export function checkAnswer(answer: ApiAnswer): void {
  try {
    violations.push(...answerProblems(answer));
  } catch (error) {
    violations.push(`${answer.method} ${answer.route}: not checked (${String(error)})`);
  }
}

/** An event as the bus publishes it, compared as it goes over the wire. */
export function checkEvent(event: unknown): void {
  const sent = JSON.parse(JSON.stringify(event)) as { type: string; data: unknown };
  const described = EVENTS[sent.type as EventType];
  if (!described) {
    violations.push(`event ${sent.type}: not described`);
    return;
  }
  note(`event ${sent.type}`);
  for (const problem of [...misfit(EventEnvelope, sent), ...misfit(described.data, sent.data)]) {
    violations.push(`event ${sent.type} ${problem}`);
  }
}

const serverFrames = new Map(
  Object.entries(SOCKET.frames)
    .filter(([name, frame]) => frame.from === "server" && name !== "event")
    .map(([name, frame]) => [name.replace("server.", ""), frame.schema]),
);

/** A frame the core sent. Events are checked where they are published (`checkEvent`). */
export function checkFrame(frame: unknown): void {
  const { op } = frame as { op?: string };
  if (op === undefined) return;
  // The socket's success has no HTTP answer to see.
  if (op === "ready") note("route GET /api/v1/events");
  const schema = serverFrames.get(op);
  if (!schema) violations.push(`frame ${op}: not described`);
  else violations.push(...misfit(schema, frame).map((it) => `frame ${op} ${it}`));
}

export function checkClose(code: number): void {
  // 1000, 1005 and 1006: the client's own closes and lost connections.
  if ([1000, 1005, 1006].includes(code) || Object.hasOwn(SOCKET.closeCodes, code)) return;
  violations.push(`socket close code ${code}: not described`);
}
