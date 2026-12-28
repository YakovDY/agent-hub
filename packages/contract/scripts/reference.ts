/** `docs/interface/reference.md`, written from the OpenAPI document and the error tables. */
import {
  COMMANDS,
  COMMON_ERRORS,
  declaredErrors,
  EVENTS,
  GATEWAY_ROAD,
  ROUTES,
  TOPICS,
} from "../src/index.ts";
import { isObject, type Json, openApiPath } from "./openapi.ts";

const PREFIX = "#/components/schemas/";

const ACCESS = {
  public: "anyone",
  person: "the user's devices",
  core: "the user's devices and another hub",
  "core:projects": "the user's devices, and another hub the user allowed to add projects",
  "core:gateway": "the user's devices, and another hub the user allowed to pass through",
} as const;

/** GitHub's anchor of a heading. */
function slug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, "")
    .replaceAll(" ", "-");
}

/** A cell of a table: no line breaks, no bare pipes. */
function cell(text: string): string {
  return text.replaceAll("\n", "\\n").replaceAll("|", "\\|");
}

export function generateReference(document: Json): string {
  const components = (document.components as Json).schemas as Record<string, Json>;
  const paths = document.paths as Record<string, Record<string, Json>>;
  /** Data types the text links to; grows while the types themselves are written. */
  const linked = new Set<string>();

  const nameOf = (node: unknown): string | null =>
    isObject(node) && typeof node.$ref === "string" ? node.$ref.slice(PREFIX.length) : null;
  const resolve = (node: unknown): Json => {
    const name = nameOf(node);
    return name === null ? (node as Json) : resolve(components[name]);
  };
  const link = (name: string): string => {
    linked.add(name);
    return `[${name}](#${slug(name)})`;
  };

  const typeOf = (node: unknown): string => {
    const name = nameOf(node);
    if (name !== null) return link(name);
    if (!isObject(node)) return "any";
    if ("const" in node) return `\`${JSON.stringify(node.const)}\``;
    if (Array.isArray(node.enum)) {
      return node.enum.map((value) => `\`${JSON.stringify(value)}\``).join(", ");
    }
    const branches = (node.anyOf ?? node.oneOf) as unknown[] | undefined;
    if (branches) return [...new Set(branches.map(typeOf))].join(" or ");
    if (node.type === "array") return `list of ${typeOf(node.items)}`;
    if (node.type === "object" && isObject(node.additionalProperties)) {
      if (!node.properties) return `map to ${typeOf(node.additionalProperties)}`;
    }
    if (node.format === "date-time") return "string (time)";
    if (node.type === "null") return "`null`";
    return Array.isArray(node.type) ? node.type.join(" or ") : String(node.type ?? "any");
  };

  /** The inline object behind nullable and list wrappers, with the path suffix it adds. */
  const nested = (node: unknown): { object: Json; suffix: string } | null => {
    if (!isObject(node) || nameOf(node) !== null) return null;
    if (isObject(node.properties)) return { object: node, suffix: "" };
    if (node.items !== undefined) {
      const found = nested(node.items);
      return found ? { object: found.object, suffix: `[]${found.suffix}` } : null;
    }
    for (const branch of ((node.anyOf ?? node.oneOf) as unknown[] | undefined) ?? []) {
      const found = nested(branch);
      if (found) return found;
    }
    return null;
  };

  const rows = (object: Json, prefix: string): string[] => {
    const required = new Set((object.required as string[] | undefined) ?? []);
    return Object.entries((object.properties as Record<string, Json>) ?? {}).flatMap(
      ([field, node]) => {
        const path = `${prefix}${field}`;
        const about = typeof node.description === "string" ? node.description : "";
        const row = `| \`${path}\` | ${cell(typeOf(node))} | ${required.has(field) ? "yes" : ""} | ${cell(about)} |`;
        const inside = nested(node);
        return inside ? [row, ...rows(inside.object, `${path}${inside.suffix}.`)] : [row];
      },
    );
  };

  /** The fields of a schema as a table, or its values when it is no object. */
  const describe = (schema: unknown): string[] => {
    const node = resolve(schema);
    const variants = (node.oneOf ?? node.anyOf) as unknown[] | undefined;
    if (variants?.every((branch) => isObject(resolve(branch).properties))) {
      return variants.flatMap((branch, index) => [
        `Variant ${index + 1}:`,
        "",
        ...describe(branch),
      ]);
    }
    if (isObject(node.properties)) {
      if (Object.keys(node.properties).length === 0) return ["No fields.", ""];
      return ["| Field | Type | Required | Meaning |", "|---|---|---|---|", ...rows(node, ""), ""];
    }
    return [`${typeOf(node)}.`, ""];
  };

  const errorLines = (errors: ReadonlyMap<number, ReadonlySet<string>>, shared: Set<string>) => {
    const own = [...errors]
      .map(([status, codes]) => {
        const list = [...codes].filter((code) => !shared.has(`${status} ${code}`)).sort();
        return list.length > 0 ? `${status} ${list.map((code) => `\`${code}\``).join(", ")}` : "";
      })
      .filter((line) => line !== "");
    return own.length > 0 ? `Errors: ${own.join("; ")}.` : "Errors: only the common ones.";
  };
  const sharedCodes = new Set(
    [COMMON_ERRORS.any, COMMON_ERRORS.device, COMMON_ERRORS.command].flatMap((table) =>
      Object.entries(table).flatMap(([status, codes]) =>
        (codes as readonly string[]).map((code) => `${status} ${code}`),
      ),
    ),
  );

  /** FB-116: the gateway's own part of the road; the routes behind it are the ones above. */
  const road = (heading: string): string[] => {
    const { limits } = GATEWAY_ROAD;
    const mib = (bytes: number) => `${bytes / 1024 / 1024} MiB`;
    return [
      `### ${heading}`,
      "",
      GATEWAY_ROAD.summary,
      "",
      `Who may call: ${ACCESS[GATEWAY_ROAD.access]}. Needs the feature \`${GATEWAY_ROAD.feature}\`.`,
      "",
      "| Header | Meaning |",
      "|---|---|",
      ...Object.entries(GATEWAY_ROAD.headers).map(
        ([name, about]) => `| \`${name}\` | ${cell(about)} |`,
      ),
      "",
      errorLines(
        new Map(
          Object.entries(GATEWAY_ROAD.errors).map(([status, codes]) => [
            Number(status),
            new Set<string>(codes),
          ]),
        ),
        new Set(),
      ),
      "",
      "| Close code | Meaning |",
      "|---|---|",
      ...Object.entries(GATEWAY_ROAD.closeCodes).map(
        ([code, about]) => `| ${code} | ${cell(about)} |`,
      ),
      "",
      `- At most ${limits.maxSteps} hubs in one road, none of them twice.`,
      `- Per device: ${limits.maxOpenRequests} requests and ${limits.maxOpenSockets} sockets open at once.`,
      `- A body at most ${mib(limits.maxBodyBytes)}, a frame from behind at most ${mib(limits.maxFrameBytes)}; more than ${mib(limits.maxBufferedBytes)} waiting closes the socket.`,
      `- ${limits.connectTimeoutMs / 1000} s to connect, then ${limits.answerTimeoutMs / 1000} s from the end of your body to the answer.`,
      "",
    ];
  };

  const contents: string[] = [];
  const body: string[] = [];

  for (const [topic, title] of Object.entries(TOPICS)) {
    const entries: string[] = [];
    body.push(`## ${title}`, "");

    for (const [key, route] of Object.entries(ROUTES)) {
      if (route.topic !== topic) continue;
      const [method = "", path = ""] = key.split(" ");
      const operation = paths[openApiPath(path)]?.[method.toLowerCase()] as Json;
      entries.push(`[\`${key}\`](#${slug(key)})`);
      const who =
        route.auth === "none"
          ? "No token."
          : `Token needed. Who may call: ${ACCESS[route.access]}.`;
      const feature = "feature" in route ? ` Needs the feature \`${route.feature}\`.` : "";
      body.push(`### \`${key}\``, "", route.summary, "", `${who}${feature}`, "");

      const parameters = (operation.parameters as Json[] | undefined) ?? [];
      const headers = "headers" in route ? Object.entries(route.headers) : [];
      if (parameters.length > 0 || headers.length > 0) {
        body.push("| Parameter | In | Required | Meaning |", "|---|---|---|---|");
        for (const parameter of parameters.filter((it) => it.in !== "header")) {
          const schema = parameter.schema as Json;
          const about = String(parameter.description ?? schema.description ?? "");
          body.push(
            `| \`${parameter.name}\` | ${parameter.in} | ${parameter.required ? "yes" : ""} | ${cell(about)} |`,
          );
        }
        for (const [name, about] of headers) {
          body.push(`| \`${name}\` | header |  | ${cell(about)} |`);
        }
        body.push("");
      }
      if ("raw" in route && "request" in route.raw) {
        body.push(`Request body: ${route.raw.request}`, "");
      }
      if (operation.requestBody && "body" in route) {
        const content = (operation.requestBody as Json).content as Record<string, Json>;
        body.push("Request body:", "", ...describe(content["application/json"]?.schema));
      }
      const status = "status" in route ? route.status : 200;
      const success = (operation.responses as Record<string, Json>)[String(status)] as Json;
      const content = success.content as Record<string, Json> | undefined;
      const result = content?.["application/json"]?.schema;
      if (result) body.push(`Answer (${status}): ${typeOf(result)}.`, "");
      else body.push(`Answer (${status}): ${"raw" in route ? route.raw.response : "empty."}`, "");
      body.push(errorLines(declaredErrors(route, "route"), sharedCodes), "");
    }

    for (const [name, command] of Object.entries(COMMANDS)) {
      if (command.topic !== topic) continue;
      const operation = paths[`/api/v1/commands/${name}`]?.post as Json;
      const request = (operation.requestBody as Json).content as Record<string, Json>;
      const accepted = (operation.responses as Record<string, Json>)["200"]?.content as Record<
        string,
        Json
      >;
      const heading = `Command \`${name}\``;
      entries.push(`[\`${name}\`](#${slug(heading)})`);
      const size = "largeBody" in command ? " The body may be up to 512 KiB." : "";
      body.push(
        `### ${heading}`,
        "",
        command.summary,
        "",
        `\`POST /api/v1/commands/${name}\`. Who may call: ${ACCESS[command.access]}.${size}`,
        "",
        "```json",
        JSON.stringify(request["application/json"]?.example, null, 2),
        "```",
        "",
        ...describe(request["application/json"]?.schema),
      );
      const result = (resolve(accepted["application/json"]?.schema).properties as Json).result;
      body.push("Result:", "", ...describe(result));
      body.push(errorLines(declaredErrors(command, "command"), sharedCodes), "");
    }

    for (const [type, event] of Object.entries(EVENTS)) {
      if (event.topic !== topic) continue;
      const heading = `Event \`${type}\``;
      entries.push(`[\`${type}\`](#${slug(heading)})`);
      const data = (document["x-agent-hub-events"] as Record<string, Json>)[type]?.data;
      body.push(
        `### ${heading}`,
        "",
        `${event.summary} Sent to ${event.access === "core" ? "every socket, another hub's too" : "the user's devices only"}.`,
        "",
        "`data`:",
        "",
        ...describe(data),
      );
    }
    if (topic === GATEWAY_ROAD.topic) {
      const heading = `The road \`ANY ${GATEWAY_ROAD.path}\``;
      entries.push(`[\`${GATEWAY_ROAD.path}\`](#${slug(heading)})`);
      body.push(...road(heading));
    }
    contents.push(`- [${title}](#${slug(title)}): ${entries.join(", ")}`);
  }

  const socket = document["x-agent-hub-socket"] as {
    path: string;
    summary: string;
    frames: Record<string, { from: string; summary: string; schema: Json }>;
    closeCodes: Record<string, string>;
    limits: Record<string, number>;
  };
  contents.push(
    "- [Event socket](#event-socket)",
    "- [Errors](#errors)",
    "- [Data types](#data-types)",
  );
  body.push("## Event socket", "", `\`GET ${socket.path}\` (WebSocket). ${socket.summary}`, "");
  for (const from of ["client", "server"]) {
    for (const [name, frame] of Object.entries(socket.frames)) {
      if (frame.from !== from) continue;
      const short = name.replace(/^(client|server)\./, "");
      body.push(
        `### ${from === "client" ? "You send" : "You receive"} \`${short}\``,
        "",
        frame.summary,
        "",
        ...describe(frame.schema),
      );
    }
  }
  body.push("### Close codes", "", "| Code | Meaning |", "|---|---|");
  for (const [code, about] of Object.entries(socket.closeCodes)) {
    body.push(`| ${code} | ${cell(about)} |`);
  }
  const { limits } = socket;
  body.push(
    "",
    "### Limits",
    "",
    `- \`auth\` within ${(limits.authTimeoutMs ?? 0) / 1000} s of connecting.`,
    `- The core pings every ${(limits.pingIntervalMs ?? 0) / 1000} s; ${(limits.silenceTimeoutMs ?? 0) / 1000} s without a frame from you closes the socket.`,
    `- At most ${limits.maxSubscriptions} conversation subscriptions per socket.`,
    `- A frame you send: at most ${(limits.maxIncomingFrameBytes ?? 0) / 1024} KiB.`,
    `- More than ${(limits.maxBufferedBytes ?? 0) / 1024 / 1024} MiB waiting to be read closes the socket.`,
    "",
  );

  body.push(
    "## Errors",
    "",
    'A route answers `{"error": {"code", "message", "details"?}}`. A rejected command answers',
    '`{"commandId", "status": "rejected", "error"}`, or the plain envelope when it was refused',
    "before the command was read (token, body). Decide by `code`; `message` is for developers.",
    "Treat a code you do not know as a general failure.",
    "",
    "| Where | Status | Codes |",
    "|---|---|---|",
  );
  const where = {
    any: "Every route",
    device: "With a token",
    command: "Every command",
    right: "What needs a right",
  };
  for (const [kind, table] of Object.entries(COMMON_ERRORS)) {
    for (const [status, codes] of Object.entries(table)) {
      body.push(
        `| ${where[kind as keyof typeof where]} | ${status} | ${(codes as string[]).map((code) => `\`${code}\``).join(", ")} |`,
      );
    }
  }
  body.push(
    "",
    `All codes: ${(document["x-agent-hub-error-codes"] as string[]).map((code) => `\`${code}\``).join(", ")}.`,
    "",
  );

  // Writing a type can link further ones: go on until every linked type is written.
  const types = new Map<string, string[]>();
  for (let more = true; more; ) {
    more = false;
    for (const name of [...linked]) {
      if (types.has(name)) continue;
      more = true;
      const schema = components[name] as Json;
      const about = typeof schema.description === "string" ? [schema.description, ""] : [];
      types.set(name, [`### ${name}`, "", ...about, ...describe(schema)]);
    }
  }
  body.push("## Data types", "");
  for (const name of [...types.keys()].sort()) body.push(...(types.get(name) as string[]));

  const head = [
    "# agent-hub API v1 reference",
    "",
    "<!-- Generated by `npm run contract:check` from packages/contract. Do not edit. -->",
    "",
    "Everything an interface can ask of the hub and be told by it. The machine-readable form is",
    "`openapi.json` (OpenAPI 3.1): beside this file in the start kit, in `packages/contract/schema/`",
    "of the repository.",
    "",
    "- All routes are under the hub's own address; bodies are JSON.",
    "- Pair once (`POST /api/v1/pair`), then sign in (`auth/challenge`, `auth/token`) and send",
    "  `Authorization: Bearer <token>`.",
    "- Read with `GET`; change things with commands, `POST /api/v1/commands/<name>`. Every command",
    "  carries a `commandId` you make (`cmd_` and a ULID). Repeating the same id and body within",
    "  24 hours gives the same answer and runs nothing twice.",
    "- Within v1 things are only added. Ignore unknown fields and event types, and have a branch",
    "  for unknown values of any list marked here or not.",
    "",
    "## Contents",
    "",
    ...contents,
    "",
  ];
  return `${[...head, ...body]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd()}\n`;
}
