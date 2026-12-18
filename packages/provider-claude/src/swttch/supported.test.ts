import { describe, expect, it } from "vitest";
import { swttchSupported } from "./supported.ts";

describe("swttchSupported", () => {
  it("is true on darwin only", () => {
    expect(swttchSupported("darwin")).toBe(true);
    expect(swttchSupported("linux")).toBe(false);
    expect(swttchSupported("win32")).toBe(false);
  });
});
