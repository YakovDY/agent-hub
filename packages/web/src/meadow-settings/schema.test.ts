import { describe, expect, it } from "vitest";
import {
  clampSettings,
  clampValue,
  DEFAULT_SETTINGS,
  SETTING_FIELDS,
  SETTING_KEYS,
} from "./schema.ts";

describe("meadow settings schema (AD-94)", () => {
  it("has bounds around every default and a positive step", () => {
    for (const key of SETTING_KEYS) {
      const f = SETTING_FIELDS[key];
      expect(f.min).toBeLessThanOrEqual(f.default);
      expect(f.default).toBeLessThanOrEqual(f.max);
      expect(f.step).toBeGreaterThan(0);
    }
    expect(DEFAULT_SETTINGS).toMatchObject({ slimeScale: 3, translucency: 10, sidebarWidth: 440 });
  });

  it("clamps a value to its bounds and gives the default for a non-number", () => {
    expect(clampValue("slimeScale", 9)).toBe(6);
    expect(clampValue("slimeScale", -2)).toBe(1);
    expect(clampValue("moveSpeed", 25)).toBe(25);
    expect(clampValue("moveSpeed", Number.NaN)).toBe(10);
    expect(clampValue("moveSpeed", Number.POSITIVE_INFINITY)).toBe(10);
    expect(clampValue("moveSpeed", "x")).toBe(10);
    expect(clampValue("moveSpeed", null)).toBe(10);
  });

  it("reads a stored record: clamp, default, drop unknown keys", () => {
    const out = clampSettings({ moveSpeed: 25, slimeScale: 9, foo: 1, holdMs: "x" });
    expect(out.moveSpeed).toBe(25);
    expect(out.slimeScale).toBe(6);
    expect(out.holdMs).toBe(2000);
    expect(out).not.toHaveProperty("foo");
    expect(Object.keys(out).sort()).toEqual([...SETTING_KEYS].sort());
  });

  it("gives all defaults for anything that is not an object", () => {
    for (const raw of [undefined, null, 5, "x", [], true]) {
      expect(clampSettings(raw)).toEqual(DEFAULT_SETTINGS);
    }
  });
});
