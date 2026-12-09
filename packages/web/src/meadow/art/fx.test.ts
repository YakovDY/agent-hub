import { describe, expect, it } from "vitest";
import { SPR } from "./fx.ts";

describe("sleep Z (art round 4, FB-30)", () => {
  it("is half size: 3x3 and 4x4 instead of 5x5 and 7x7", () => {
    expect(SPR.z?.(0)).toEqual(["www", ".w.", "www"]);
    expect(SPR.z?.(1)).toEqual(["wwww", "..w.", ".w..", "wwww"]);
  });
});
