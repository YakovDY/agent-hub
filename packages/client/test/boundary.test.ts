/** The library runs in a browser and in Node: no React, no DOM, nothing of our web client. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");
const ALLOWED = new Set(["@agent-hub/contract", "ulid", "zod"]);
const IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm;
const DOM =
  /\b(window|document|navigator|localStorage|sessionStorage|HTMLElement)\s*[.[(]|globalThis\.(window|document|navigator|localStorage)/;
const COMMENT = /^\s*(\/\/|\*|\/\*)/;

const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) =>
  f.endsWith(".ts"),
);

describe("library boundary", () => {
  it("imports only the contract, ulid, zod's types and itself", () => {
    const bad: string[] = [];
    for (const file of sources) {
      for (const match of readFileSync(join(SRC, file), "utf8").matchAll(IMPORT)) {
        const from = match[1] ?? "";
        const own = from.startsWith("./") && !from.includes("..");
        if (!own && !ALLOWED.has(from)) bad.push(`${file}: ${from}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("touches no page", () => {
    const bad: string[] = [];
    for (const file of sources) {
      readFileSync(join(SRC, file), "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (!COMMENT.test(line) && DOM.test(line))
            bad.push(`${file}:${index + 1} ${line.trim()}`);
        });
    }
    expect(bad).toEqual([]);
  });
});

describe("public surface", () => {
  it("is this list: every name in it is a promise to other people's interfaces", async () => {
    expect(Object.keys(await import("../src/index.ts")).sort()).toEqual([
      "ApiError",
      "CLIENT_VERSION",
      "ErrorCodes",
      "NetworkError",
      "NotPairedError",
      "can",
      "commandIdOf",
      "createHub",
      "indexedDbStore",
      "isUnsettled",
      "memoryStore",
      "newCommandId",
      "providerOf",
      "providerText",
      "visibleText",
    ]);
  });
});
