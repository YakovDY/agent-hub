import { describe, expect, it } from "vitest";
import {
  clampChannel,
  hexToRgb,
  isHexColor,
  parseChannel,
  rgbToHex,
  withChannel,
} from "./colour.ts";

describe("project colour conversion (FB-71, FB-114)", () => {
  it("accepts #rrggbb in either case and nothing else", () => {
    for (const ok of ["#0090FF", "#0090ff", "#aBcDeF"]) expect(isHexColor(ok), ok).toBe(true);
    for (const bad of ["0090FF", "#0090F", "#0090FFF", "#GGGGGG", "", "#0090FF "]) {
      expect(isHexColor(bad), bad).toBe(false);
    }
  });

  it("turns HEX into channels and back, upper-case and padded", () => {
    expect(hexToRgb("#0090ff")).toEqual([0, 144, 255]);
    expect(hexToRgb("#009")).toBeNull();
    expect(rgbToHex([0, 144, 255])).toBe("#0090FF");
    expect(rgbToHex([1, 2, 10])).toBe("#01020A");
    expect(withChannel("#0090FF", 0, 255)).toBe("#FF90FF");
    expect(withChannel("#0090FF", 1, 0)).toBe("#0000FF");
    expect(withChannel("#0090FF", 2, 16)).toBe("#009010");
  });

  it("takes a channel only as a whole number from 0 to 255", () => {
    expect(parseChannel("0")).toBe(0);
    expect(parseChannel("255")).toBe(255);
    for (const bad of ["", " ", "256", "-1", "1.5", "1e2", "0255", "abc", "12 "]) {
      expect(parseChannel(bad), bad).toBeNull();
    }
  });

  it("clamps a left field to the range and drops what is not a number", () => {
    expect(clampChannel("300")).toBe(255);
    expect(clampChannel("-5")).toBe(0);
    expect(clampChannel("12,6")).toBe(13);
    expect(clampChannel(" 42 ")).toBe(42);
    for (const bad of ["", "-", "abc", "1e9"]) expect(clampChannel(bad), bad).toBeNull();
  });
});
