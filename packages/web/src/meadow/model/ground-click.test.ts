import { describe, expect, it } from "vitest";
import { CLICK_MS } from "./gesture.ts";
import { GroundPress } from "./ground-click.ts";

const sel = { sessionId: "s1", agentId: null };

describe("empty-ground click (FB-56)", () => {
  it("a click on ground with a selection clears it", () => {
    const g = new GroundPress();
    g.down(10, 10, 0, false, false);
    g.move(12, 11);
    expect(g.up(13, 12, CLICK_MS, sel)).toBe(true);
  });

  it("a click on ground with nothing selected does nothing", () => {
    const g = new GroundPress();
    g.down(10, 10, 0, false, false);
    expect(g.up(10, 10, 50, null)).toBe(false);
  });

  it("a drag or a long press is no click", () => {
    const g = new GroundPress();
    g.down(10, 10, 0, false, false);
    g.move(30, 10);
    expect(g.up(10, 10, 50, sel)).toBe(false);
    g.down(10, 10, 0, false, false);
    expect(g.up(10, 10, CLICK_MS + 1, sel)).toBe(false);
  });

  it("a press on a slime or on the dot never counts", () => {
    const g = new GroundPress();
    g.down(10, 10, 0, true, false);
    expect(g.up(10, 10, 50, sel)).toBe(false);
    g.down(10, 10, 0, false, true);
    expect(g.up(10, 10, 50, sel)).toBe(false);
  });

  it("a cancelled press does not fire, and a release fires once", () => {
    const g = new GroundPress();
    g.down(10, 10, 0, false, false);
    g.cancel();
    expect(g.up(10, 10, 50, sel)).toBe(false);
    g.down(10, 10, 0, false, false);
    expect(g.up(10, 10, 50, sel)).toBe(true);
    expect(g.up(10, 10, 60, sel)).toBe(false);
  });
});
