/** FB-109: the full date on a message's time (hover, focus, long press) and the day labels. */
import { readFileSync } from "node:fs";
import type { ConversationItem } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatFullDateTime } from "../i18n/format.ts";
import { ConversationItems } from "../pages/ConversationPage.tsx";
import { anchorNode, neighbourAnchor } from "./conversation-scroll.ts";
import { dayLabel } from "./DayDivider.tsx";
import { timeKeyTarget } from "./ItemTime.tsx";
import { createLongPress, LONG_PRESS_MS } from "./long-press.ts";
import { placeTimeTip, TIP_GAP } from "./time-tip.ts";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

describe("full date and day labels", () => {
  it("writes the full date and time without the year mark", () => {
    expect(formatFullDateTime(new Date(2026, 11, 23, 14, 5, 9))).toBe("23 грудня 2026, 14:05:09");
  });

  it("names today and yesterday, and shows the year only when it differs", () => {
    expect(dayLabel("2026-12-23", "2026-12-23")).toBe("Сьогодні");
    expect(dayLabel("2026-12-22", "2026-12-23")).toBe("Вчора");
    expect(dayLabel("2026-12-21", "2026-12-23")).toBe("21 грудня");
    expect(dayLabel("2025-12-21", "2026-12-23")).toBe("21 грудня 2025");
    expect(dayLabel("2026-12-31", "2027-01-01")).toBe("Вчора");
    expect(dayLabel("2026-12-30", "2027-01-01")).toBe("30 грудня 2026");
  });
});

describe("the conversation's times", () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 11, 23, 15) }));
  afterEach(() => vi.useRealTimers());

  const item = (itemId: string, day: number): ConversationItem => ({
    itemId,
    kind: "assistant_text",
    at: new Date(2026, 11, day, 14, 5, 9).toISOString(),
    agentId: null,
    parentToolUseId: null,
    cut: false,
    text: itemId,
  });

  const render = () =>
    renderToStaticMarkup(
      <ConversationItems
        items={[item("a", 22), item("b", 23)]}
        sessionId="s"
        hasEarlier={true}
        loadingEarlier={false}
        onLoadEarlier={() => {}}
      />,
    );

  it("gives each time its full date as a tooltip and one tab stop, on the newest", () => {
    const times = render().match(/<time [^>]*item-time[^>]*>/g) ?? [];
    expect(render()).not.toContain("time-tip");
    expect(times).toHaveLength(2);
    expect(times[0]).toContain('aria-description="22 грудня 2026, 14:05:09"');
    expect(times[0]).toContain('tabindex="-1"');
    expect(times[1]).toContain('aria-description="23 грудня 2026, 14:05:09"');
    expect(times[1]).toContain('tabindex="0"');
  });

  it("draws a divider before each day's first item", () => {
    const html = render();
    const order = ["Вчора", 'data-item-id="a"', "Сьогодні", 'data-item-id="b"'].map((text) =>
      html.indexOf(text),
    );
    expect(order[0]).toBeGreaterThan(-1);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(html.match(/class="day-divider"/g)).toHaveLength(2);
  });

  it("moves between the times with the arrows, Home and End", () => {
    expect(timeKeyTarget("ArrowUp", 2, 5)).toBe(1);
    expect(timeKeyTarget("ArrowUp", 0, 5)).toBe(0);
    expect(timeKeyTarget("ArrowDown", 4, 5)).toBe(4);
    expect(timeKeyTarget("Home", 3, 5)).toBe(0);
    expect(timeKeyTarget("End", 0, 5)).toBe(4);
    expect(timeKeyTarget("Tab", 0, 5)).toBeNull();
  });
});

describe("long press on the phone", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const touch = { pointerType: "touch", clientX: 100, clientY: 200 };

  it("fires once after a resting finger", () => {
    const fired = vi.fn();
    const press = createLongPress(fired);
    press.start(touch);
    press.move({ clientX: 104, clientY: 203 });
    vi.advanceTimersByTime(LONG_PRESS_MS - 1);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fired).toHaveBeenCalledOnce();
  });

  it("gives way to a scroll, a tap and a mouse", () => {
    const fired = vi.fn();
    const press = createLongPress(fired);
    press.start(touch);
    press.move({ clientX: 100, clientY: 230 });
    vi.advanceTimersByTime(LONG_PRESS_MS);
    // A tap, and the browser taking the pointer for scrolling, both cancel.
    press.start(touch);
    press.cancel();
    press.start({ ...touch, pointerType: "mouse" });
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(fired).not.toHaveBeenCalled();
  });

  it("leaves the time unselectable and the line below it free by touch", () => {
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.item-time \{[^}]*user-select: none/);
    expect(css).toMatch(/\.item-time \{[^}]*-webkit-touch-callout: none/);
    expect(css).toMatch(/padding: var\(--space-3\) var\(--space-1\) var\(--space-1\);/);
    expect(css).not.toMatch(/\.item-time[^{]*\{[^}]*touch-action: none/);
  });
});

describe("tooltip placement", () => {
  const area = { left: 0, top: 100, right: 360, bottom: 700 };
  const tip = { width: 180, height: 24 };
  const time = (left: number, top: number) => ({ left, top, right: left + 30, bottom: top + 16 });

  it("goes above, and below at the top edge", () => {
    expect(placeTimeTip(time(60, 300), area, tip)).toEqual({ left: 0, top: -24 - TIP_GAP });
    expect(placeTimeTip(time(60, 108), area, tip)).toEqual({ left: 0, top: 16 + TIP_GAP });
    expect(placeTimeTip(time(60, 684), area, tip).top).toBeLessThan(0);
  });

  it("stays inside both sides", () => {
    expect(placeTimeTip(time(300, 300), area, tip).left).toBe(360 - TIP_GAP - 180 - 300);
    expect(placeTimeTip(time(0, 300), area, tip).left).toBe(TIP_GAP);
  });
});

describe("previous and next with day dividers (FB-109)", () => {
  const node = (kind: string, offsetTop: number, previousElementSibling: unknown = null) => ({
    dataset: { kind },
    offsetTop,
    previousElementSibling: previousElementSibling as Element | null,
  });

  it("counts a message that opens a day from its divider", () => {
    const first = node("user_text", 48, node("day", 12));
    const second = node("user_text", 448, node("day", 412));
    expect(anchorNode(node("user_text", 200, node("actions", 160))).offsetTop).toBe(200);
    const tops = new Map([
      ["a", (anchorNode(first) as { offsetTop: number }).offsetTop],
      ["b", (anchorNode(second) as { offsetTop: number }).offsetTop],
    ]);
    const ids = ["a", "b"];
    const view = (scrollTop: number) => ({ scrollTop, height: 300 });
    // At the very top the first message counts as current: nothing before it, next is the second.
    expect(neighbourAnchor(ids, tops, view(0), "previous")).toBeNull();
    expect(neighbourAnchor(ids, tops, view(0), "next")).toBe("b");
    // Right after a jump to the second (8 px above its divider).
    expect(neighbourAnchor(ids, tops, view(404), "previous", "b")).toBe("a");
    expect(neighbourAnchor(ids, tops, view(404), "previous")).toBe("a");
    expect(neighbourAnchor(ids, tops, view(404), "next")).toBeNull();
  });
});
