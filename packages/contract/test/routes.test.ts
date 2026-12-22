import { readFileSync } from "node:fs";
import { Validator } from "@seriousme/openapi-schema-validator";
import { describe, expect, it } from "vitest";
import { findRemovedApi } from "../scripts/breaking.ts";
import {
  DEFAULT_OPENAPI_PATH,
  DEFAULT_REFERENCE_PATH,
  generateApiDocs,
} from "../scripts/contract-check.ts";
import { exampleBody, type Json } from "../scripts/openapi.ts";
import { COMMANDS, EVENTS, EventTypes, ROUTES, v1Schemas } from "../src/index.ts";

const docs = generateApiDocs();
const document = (): Json => JSON.parse(docs.openapi);

describe("the description of the API", () => {
  it("has a valid example for every command", () => {
    for (const [name, command] of Object.entries(COMMANDS)) {
      const parsed = command.body.safeParse(exampleBody(command.example));
      expect([name, parsed.error?.issues]).toEqual([name, undefined]);
    }
  });

  it("names the parts of every path, and every event's data", () => {
    for (const [key, route] of Object.entries(ROUTES)) {
      const named = [...key.matchAll(/:([A-Za-z]+)/g)].map((match) => match[1] as string);
      const described = "params" in route ? Object.keys(route.params.shape) : [];
      expect([key, described.sort()]).toEqual([key, named.sort()]);
    }
    expect(Object.keys(EVENTS).sort()).toEqual(Object.values(EventTypes).sort());
    const known = new Set<unknown>(Object.values(v1Schemas));
    for (const [type, event] of Object.entries(EVENTS)) {
      expect([type, known.has(event.data)]).toEqual([type, true]);
    }
  });

  it("keeps story numbers out of what readers see", () => {
    expect(docs.reference).not.toMatch(/\b(FB|AD|E0\d|OKR)-\d/);
    expect(docs.openapi).not.toMatch(/\b(FB|AD|OKR)-\d/);
  });

  it("is a valid OpenAPI 3.1 document", async () => {
    const result = await new Validator().validate(document());
    expect(result.errors).toBeUndefined();
    expect(result.valid).toBe(true);
  });

  it("is committed as generated, and generated the same each time", () => {
    expect(readFileSync(DEFAULT_OPENAPI_PATH, "utf8")).toBe(docs.openapi);
    expect(readFileSync(DEFAULT_REFERENCE_PATH, "utf8")).toBe(docs.reference);
    expect(generateApiDocs()).toEqual(docs);
  });

  it("has no dead link inside the reference", () => {
    const anchors = new Set(
      [...docs.reference.matchAll(/^#{2,3} (.+)$/gm)].map((match) =>
        (match[1] as string)
          .toLowerCase()
          .replace(/[^a-z0-9 _-]/g, "")
          .replaceAll(" ", "-"),
      ),
    );
    const links = [...docs.reference.matchAll(/\]\(#([^)]+)\)/g)].map((match) => match[1]);
    expect(links.filter((link) => !anchors.has(link as string))).toEqual([]);
  });

  it("refuses a removed route, command, event or access, and a newly required body field", () => {
    type Paths = Record<string, Record<string, Json>>;
    expect(findRemovedApi(document(), document())).toEqual([]);
    const changed = (change: (next: Json & { paths: Paths }) => void) => {
      const next = document() as Json & { paths: Paths };
      change(next);
      return findRemovedApi(document(), next).join("\n");
    };
    expect(changed((next) => delete next.paths["/api/v1/snapshot"])).toContain(
      "GET /api/v1/snapshot: removed",
    );
    expect(changed((next) => delete next.paths["/api/v1/commands/sessions.stop"])).toContain(
      "sessions.stop: removed",
    );
    expect(
      changed((next) => delete (next["x-agent-hub-events"] as Json)["session.added"]),
    ).toContain("event session.added: removed");
    expect(
      changed((next) => {
        (next.paths["/api/v1/snapshot"]?.get as Json)["x-access"] = "person";
      }),
    ).toContain("access narrowed");
    const schemaOf = (next: Json, name: string) =>
      ((next.components as Json).schemas as Record<string, Json>)[name] as {
        properties: Json;
        required: string[];
      };
    expect(
      changed((next) => {
        const body = schemaOf(next, "SessionsStop");
        body.properties.force = { type: "boolean" };
        body.required.push("force");
      }),
    ).toContain("body.force: property newly required");
    expect(changed((next) => schemaOf(next, "SessionsStop").required.push("interrupt"))).toContain(
      "body.interrupt: property newly required",
    );
    expect(changed((next) => delete schemaOf(next, "Session").properties.title)).toContain(
      ".title: property removed",
    );
    // Additions pass.
    expect(
      changed((next) => {
        schemaOf(next, "SessionsStop").properties.force = { type: "boolean" };
        next.paths["/api/v1/new"] = { get: { responses: {} } };
      }),
    ).toBe("");
  });
});
