/**
 * contract:check: regenerates `schema/v1.json` from the zod schemas in `src/v1` and refuses
 * any non-additive change against the committed file (C7, AD-11).
 *
 * Usage: node --conditions=development packages/contract/scripts/contract-check.ts [committedPath]
 *
 * Exit 1 lists the breaking changes and leaves the committed file as it is. Exit 0 writes
 * the regenerated file (unchanged bytes when nothing changed).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { API_VERSION, v1Schemas } from "../src/index.ts";

type JsonObject = { [key: string]: unknown };

export interface SchemaDocument {
  $schema: string;
  $comment: string;
  apiVersion: number;
  schemas: Record<string, unknown>;
}

export const DEFAULT_SCHEMA_PATH = fileURLToPath(new URL("../schema/v1.json", import.meta.url));

/** JSON Schema for every named v1 schema, as clients must accept it (`io: "input"`). */
export function generateSchemaDocument(): SchemaDocument {
  const schemas: Record<string, unknown> = {};
  for (const name of Object.keys(v1Schemas).sort()) {
    const schema = v1Schemas[name as keyof typeof v1Schemas];
    const json = z.toJSONSchema(schema, { io: "input", target: "draft-2020-12" }) as JsonObject;
    delete json.$schema;
    schemas[name] = json;
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $comment: "Generated from packages/contract/src/v1 by `npm run contract:check`. Do not edit.",
    apiVersion: API_VERSION,
    schemas,
  };
}

export function serializeSchemaDocument(doc: SchemaDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typesOf(schema: JsonObject): string[] | null {
  const type = schema.type;
  if (type === undefined) return null;
  return (Array.isArray(type) ? type : [type]).map(String).sort();
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function compareSchema(before: unknown, after: unknown, path: string, out: string[]): void {
  if (!isObject(before) || !isObject(after)) return;

  const beforeTypes = typesOf(before);
  const afterTypes = typesOf(after);
  if (beforeTypes !== null && !sameJson(beforeTypes, afterTypes)) {
    out.push(
      `${path}: type changed from ${beforeTypes.join("|")} to ${afterTypes?.join("|") ?? "any"}`,
    );
  }

  if ("const" in before && (!("const" in after) || !sameJson(before.const, after.const))) {
    out.push(`${path}: const value ${JSON.stringify(before.const)} removed`);
  }

  if (!("const" in before) && "const" in after) {
    out.push(`${path}: const ${JSON.stringify(after.const)} added (narrows the value)`);
  }

  if (!Array.isArray(before.enum) && Array.isArray(after.enum) && !("const" in before)) {
    out.push(`${path}: enum added (narrows the value)`);
  }

  if (after.pattern !== undefined && !sameJson(before.pattern, after.pattern)) {
    out.push(
      before.pattern === undefined
        ? `${path}: pattern added`
        : `${path}: pattern changed from ${JSON.stringify(before.pattern)}`,
    );
  }

  if (after.additionalProperties === false && before.additionalProperties !== false) {
    out.push(`${path}: additionalProperties false added`);
  }

  if (Array.isArray(before.enum) && Array.isArray(after.enum)) {
    const afterValues = after.enum.map((value) => JSON.stringify(value));
    for (const value of before.enum) {
      if (!afterValues.includes(JSON.stringify(value))) {
        out.push(`${path}: enum value ${JSON.stringify(value)} removed`);
      }
    }
  }

  const beforeProps = isObject(before.properties) ? before.properties : {};
  const afterProps = isObject(after.properties) ? after.properties : {};
  for (const key of Object.keys(beforeProps)) {
    if (!(key in afterProps)) {
      out.push(`${path}.${key}: property removed`);
      continue;
    }
    compareSchema(beforeProps[key], afterProps[key], `${path}.${key}`, out);
  }

  const beforeRequired = new Set(Array.isArray(before.required) ? before.required : []);
  const afterRequired = Array.isArray(after.required) ? after.required : [];
  for (const key of afterRequired) {
    if (typeof key === "string" && key in beforeProps && !beforeRequired.has(key)) {
      out.push(`${path}.${key}: property newly required`);
    }
  }

  compareSchema(before.items, after.items, `${path}[]`, out);
  compareSchema(before.additionalProperties, after.additionalProperties, `${path}{}`, out);

  for (const keyword of ["anyOf", "oneOf", "allOf"] as const) {
    const beforeList = before[keyword];
    if (!Array.isArray(beforeList)) continue;
    const afterList = Array.isArray(after[keyword]) ? (after[keyword] as unknown[]) : [];
    beforeList.forEach((branch, index) => {
      if (index >= afterList.length) {
        out.push(`${path}.${keyword}[${index}]: branch removed`);
      } else {
        compareSchema(branch, afterList[index], `${path}.${keyword}[${index}]`, out);
      }
    });
  }
}

/** Every non-additive change from `committed` to `generated`; empty when additive only. */
export function findBreakingChanges(committed: unknown, generated: SchemaDocument): string[] {
  const out: string[] = [];
  const before = isObject(committed) && isObject(committed.schemas) ? committed.schemas : null;
  if (before === null) {
    return ["(root): committed file has no `schemas` object"];
  }
  for (const name of Object.keys(before)) {
    if (!(name in generated.schemas)) {
      out.push(`${name}: schema removed`);
      continue;
    }
    compareSchema(before[name], generated.schemas[name], name, out);
  }
  return out;
}

function readCommitted(path: string): { text: string; json: unknown } | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return { text, json: JSON.parse(text) };
}

export function runContractCheck(committedPath: string): number {
  const generated = generateSchemaDocument();
  const next = serializeSchemaDocument(generated);
  let committed: { text: string; json: unknown } | null;
  try {
    committed = readCommitted(committedPath);
  } catch (error) {
    process.stderr.write(`contract:check: cannot read ${committedPath}: ${String(error)}\n`);
    return 1;
  }
  if (committed !== null) {
    const changes = findBreakingChanges(committed.json, generated);
    if (changes.length > 0) {
      process.stderr.write(
        `contract:check: non-additive changes against ${committedPath}:\n${changes
          .map((change) => `  - ${change}`)
          .join("\n")}\n`,
      );
      return 1;
    }
    if (committed.text === next) {
      process.stdout.write("contract:check: schema unchanged\n");
      return 0;
    }
  }
  writeFileSync(committedPath, next);
  process.stdout.write(`contract:check: wrote ${committedPath} (additive changes only)\n`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = runContractCheck(resolve(process.argv[2] ?? DEFAULT_SCHEMA_PATH));
}
