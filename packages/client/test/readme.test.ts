/** The README's example is `readme-example.ts`, which `npm run typecheck` checks. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8");

describe("README", () => {
  it("shows the example that is type-checked", () => {
    const block = /```ts\n([\s\S]*?)```/.exec(read("../README.md"))?.[1];
    expect(block?.replaceAll("\r\n", "\n")).toBe(
      read("readme-example.ts").replaceAll("\r\n", "\n"),
    );
  });
});
