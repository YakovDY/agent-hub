import { describe, expect, it } from "vitest";
import { osKind } from "./os.ts";

describe("osKind", () => {
  it("maps platforms", () => {
    expect(osKind("darwin")).toBe("darwin");
    expect(osKind("win32")).toBe("win32");
    expect(osKind("linux")).toBe("linux");
    expect(osKind("freebsd")).toBe("linux");
  });
});
