import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SCHEMA_PATH,
  findBreakingChanges,
  generateSchemaDocument,
  type SchemaDocument,
  serializeSchemaDocument,
} from "../scripts/contract-check.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/contract-check.ts", import.meta.url));

type Schema = { properties: Record<string, unknown>; required: string[] };

function clone(doc: SchemaDocument): SchemaDocument & { schemas: Record<string, Schema> } {
  return JSON.parse(JSON.stringify(doc));
}

function schemaOf(doc: { schemas: Record<string, Schema> }, name: string): Schema {
  const schema = doc.schemas[name];
  if (!schema) throw new Error(`no schema ${name}`);
  return schema;
}

function runCheck(path: string) {
  return spawnSync(process.execPath, ["--conditions=development", SCRIPT, path], {
    encoding: "utf8",
  });
}

describe("contract:check", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-hub-contract-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("matches the committed schema/v1.json", () => {
    expect(readFileSync(DEFAULT_SCHEMA_PATH, "utf8")).toBe(
      serializeSchemaDocument(generateSchemaDocument()),
    );
  });

  it("accepts additive changes only", () => {
    const generated = generateSchemaDocument();
    const older = clone(generated);
    // The committed file lacked a field and a whole schema: both are additions now.
    const meta = schemaOf(older, "Meta");
    delete meta.properties.coreVersion;
    meta.required = meta.required.filter((key) => key !== "coreVersion");
    delete older.schemas.ErrorBody;
    expect(findBreakingChanges(older, generated)).toEqual([]);
  });

  it("reports removed schemas, removed properties, changed types and newly required properties", () => {
    const generated = generateSchemaDocument();
    const committed = clone(generated);
    const meta = schemaOf(committed, "Meta");
    const errorBody = schemaOf(committed, "ErrorBody");
    meta.properties.host = { type: "string" };
    meta.properties.apiVersion = { const: 2 };
    errorBody.properties.code = { type: "number" };
    errorBody.required = errorBody.required.filter((key) => key !== "message");
    committed.schemas.Gone = { properties: {}, required: [] };

    expect(findBreakingChanges(committed, generated).sort()).toEqual(
      [
        "ErrorBody.code: type changed from number to string",
        "ErrorBody.message: property newly required",
        "Gone: schema removed",
        "Meta.apiVersion: const value 2 removed",
        "Meta.host: property removed",
      ].sort(),
    );
  });

  it("reports a removed enum value", () => {
    const committed = { schemas: { X: { type: "string", enum: ["a", "b"] } } };
    const generated = {
      ...generateSchemaDocument(),
      schemas: { X: { type: "string", enum: ["a"] } },
    };
    expect(findBreakingChanges(committed, generated)).toEqual(['X: enum value "b" removed']);
  });

  it("reports narrowing an existing field: const, enum, pattern, closed object", () => {
    const committed = {
      schemas: {
        X: {
          type: "object",
          properties: {
            a: { type: "number" },
            b: { type: "string" },
            c: { type: "string" },
            d: { type: "string", pattern: "^x" },
          },
        },
      },
    };
    const generated = {
      ...generateSchemaDocument(),
      schemas: {
        X: {
          type: "object",
          additionalProperties: false,
          properties: {
            a: { type: "number", const: 1 },
            b: { type: "string", enum: ["x"] },
            c: { type: "string", pattern: "^y" },
            d: { type: "string", pattern: "^xy" },
          },
        },
      },
    };
    expect(findBreakingChanges(committed, generated).sort()).toEqual(
      [
        "X: additionalProperties false added",
        "X.a: const 1 added (narrows the value)",
        "X.b: enum added (narrows the value)",
        "X.c: pattern added",
        'X.d: pattern changed from "^x"',
      ].sort(),
    );
  });

  it("exits non-zero against a committed schema with an extra field and leaves it untouched", () => {
    const committed = clone(generateSchemaDocument());
    schemaOf(committed, "Meta").properties.removedField = { type: "string" };
    const path = join(dir, "v1.json");
    const text = serializeSchemaDocument(committed);
    writeFileSync(path, text);

    const result = runCheck(path);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Meta.removedField: property removed");
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("writes the regenerated schema and exits 0 when changes are additive", () => {
    const older = clone(generateSchemaDocument());
    delete older.schemas.ErrorEnvelope;
    const path = join(dir, "v1.json");
    writeFileSync(path, serializeSchemaDocument(older));

    const result = runCheck(path);
    expect(result.status).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(serializeSchemaDocument(generateSchemaDocument()));
  });
});
