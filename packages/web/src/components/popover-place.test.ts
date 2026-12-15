import { describe, expect, it } from "vitest";
import { placePopover } from "./popover-place.ts";

const view = { width: 1000, height: 800 };
const size = { width: 320, height: 300 };

describe("placePopover (FB-75: the picker in the top-level layer)", () => {
  it("opens on the preferred side when it fits, from the trigger's left edge", () => {
    const chip = { top: 700, bottom: 726, left: 400 };
    expect(placePopover(chip, size, view, "up")).toEqual({
      up: true,
      top: 396,
      left: 400,
      width: 320,
      maxHeight: 688,
    });
    const field = { top: 100, bottom: 148, left: 40 };
    expect(placePopover(field, size, view, "down")).toEqual({
      up: false,
      top: 152,
      left: 40,
      width: 320,
      maxHeight: 640,
    });
  });

  it("flips to the other side when only that one fits", () => {
    const nearTop = { top: 60, bottom: 86, left: 40 };
    const placed = placePopover(nearTop, size, view, "up");
    expect(placed.up).toBe(false);
    expect(placed.top).toBe(90);
    const nearBottom = { top: 700, bottom: 748, left: 40 };
    expect(placePopover(nearBottom, size, view, "down").up).toBe(true);
  });

  it("takes the roomier side with its height capped when neither fits", () => {
    const short = { width: 1000, height: 400 };
    const placed = placePopover(
      { top: 250, bottom: 276, left: 40 },
      { width: 320, height: 500 },
      short,
      "down",
    );
    expect(placed.up).toBe(true);
    expect(placed.maxHeight).toBe(238);
    expect(placed.top).toBe(8);
  });

  it("is clamped into the viewport horizontally and narrowed on a small screen", () => {
    const right = placePopover({ top: 700, bottom: 726, left: 900 }, size, view, "up");
    expect(right.left).toBe(1000 - 320 - 8);
    const left = placePopover({ top: 700, bottom: 726, left: -20 }, size, view, "up");
    expect(left.left).toBe(8);
    const narrow = placePopover(
      { top: 500, bottom: 526, left: 10 },
      size,
      { width: 300, height: 600 },
      "up",
    );
    expect(narrow.width).toBe(284);
    expect(narrow.left).toBe(8);
  });
});
