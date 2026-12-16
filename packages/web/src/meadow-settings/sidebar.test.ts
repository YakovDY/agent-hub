import { describe, expect, it } from "vitest";
import { clampSettings, DEFAULT_SETTINGS, SETTING_FIELDS } from "./schema.ts";
import {
  clampSidebarWidth,
  meadowOnOf,
  SIDEBAR_KEY_STEP,
  sidebarSideOf,
  widthFromKey,
  widthFromPointer,
} from "./sidebar.ts";

const { min, max } = SETTING_FIELDS.sidebarWidth;

describe("sidebar drag and keys (FB-39)", () => {
  it("clamps a dragged width into the setting's bounds and rounds it", () => {
    expect(clampSidebarWidth(100)).toBe(min);
    expect(clampSidebarWidth(5000)).toBe(max);
    expect(clampSidebarWidth(500.6)).toBe(501);
    expect(clampSidebarWidth(Number.NaN)).toBe(SETTING_FIELDS.sidebarWidth.default);
  });

  it("measures the width from the pointer on the left or the right edge", () => {
    const hub = { left: 0, right: 1400 };
    expect(widthFromPointer(500, hub, "left")).toBe(500);
    expect(widthFromPointer(900, hub, "right")).toBe(500);
    expect(widthFromPointer(10, hub, "left")).toBe(min);
    expect(widthFromPointer(10, hub, "right")).toBe(max);
  });

  it("moves by 16 px with the arrow that points where the divider goes", () => {
    expect(SIDEBAR_KEY_STEP).toBe(16);
    expect(widthFromKey("ArrowRight", 440, "left")).toBe(456);
    expect(widthFromKey("ArrowLeft", 440, "left")).toBe(424);
    expect(widthFromKey("ArrowLeft", 440, "right")).toBe(456);
    expect(widthFromKey("ArrowRight", 440, "right")).toBe(424);
    expect(widthFromKey("ArrowRight", max, "left")).toBe(max);
    expect(widthFromKey("ArrowLeft", min, "left")).toBe(min);
    expect(widthFromKey("Enter", 440, "left")).toBeNull();
  });
});

describe("sidebar side setting (FB-39)", () => {
  it("defaults to the left, also for a record saved before the field existed", () => {
    expect(DEFAULT_SETTINGS.sidebarSide).toBe(0);
    const { sidebarSide: _drop, ...old } = DEFAULT_SETTINGS;
    expect(clampSettings(old).sidebarSide).toBe(0);
    expect(sidebarSideOf(clampSettings(old))).toBe("left");
  });

  it("reads 1 as the right and clamps anything else into 0..1", () => {
    expect(sidebarSideOf(clampSettings({ sidebarSide: 1 }))).toBe("right");
    expect(clampSettings({ sidebarSide: 7 }).sidebarSide).toBe(1);
    expect(clampSettings({ sidebarSide: "x" }).sidebarSide).toBe(0);
  });
});

describe("meadowOn (FB-46)", () => {
  it("is on by default, old records read as on, and only 0 turns it off", () => {
    expect(DEFAULT_SETTINGS.meadowOn).toBe(1);
    const { meadowOn: _drop, ...old } = DEFAULT_SETTINGS;
    expect(meadowOnOf(clampSettings(old))).toBe(true);
    expect(meadowOnOf(clampSettings({ meadowOn: 0 }))).toBe(false);
    expect(clampSettings({ meadowOn: 7 }).meadowOn).toBe(1);
    expect(clampSettings({ meadowOn: "x" }).meadowOn).toBe(1);
  });
});
