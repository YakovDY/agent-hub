/** The link may use only the contract, the platform package and Node's own modules. */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"']+)\1/g;
const ALLOWED = [/^node:/, /^\.\//, /^@agent-hub\/(contract|platform)($|\/)/];

describe("remote-core boundary", () => {
  it("imports only the contract and the platform package", () => {
    const offenders = readdirSync(SRC)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .flatMap((name) =>
        [...readFileSync(join(SRC, name), "utf8").matchAll(SPECIFIER)]
          .map((match) => match[2] as string)
          .filter((specifier) => !ALLOWED.some((pattern) => pattern.test(specifier)))
          .map((specifier) => `${name}: ${specifier}`),
      );
    expect(offenders).toEqual([]);
  });
});
