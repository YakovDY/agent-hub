import { describe, expect, it } from "vitest";
import { swttchConfigFor, swttchSupported } from "./supported.ts";

describe("swttchSupported", () => {
  it("is true on darwin only", () => {
    expect(swttchSupported("darwin")).toBe(true);
    expect(swttchSupported("linux")).toBe(false);
    expect(swttchSupported("win32")).toBe(false);
  });
});

describe("swttchConfigFor", () => {
  const config = { enabled: true, holder: true, registryDir: "/r" };
  it("leaves the config alone on darwin and turns both switches off elsewhere", () => {
    expect(swttchConfigFor(config, "darwin")).toBe(config);
    const off = { enabled: false, holder: false, registryDir: "/r" };
    expect(swttchConfigFor(config, "linux")).toEqual(off);
    expect(swttchConfigFor(config, "win32")).toEqual(off);
  });
});
