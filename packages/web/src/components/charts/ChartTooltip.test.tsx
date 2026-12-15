/** FB-76: tooltip placement (above, flipped below, clamped) and markup. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BarList } from "./BarList.tsx";
import { placeTooltip, TooltipBox } from "./ChartTooltip.tsx";

const viewport = { width: 400, height: 600 };
const size = { width: 120, height: 30 };

describe("placeTooltip", () => {
  it("sits above the mark, centred on it", () => {
    const p = placeTooltip({ top: 300, bottom: 312, left: 100, right: 200 }, size, viewport);
    expect(p.up).toBe(true);
    expect(p.left).toBe(90);
    expect(p.top).toBe(300 - 6 - 30);
  });

  it("flips below when there is no room above", () => {
    const p = placeTooltip({ top: 20, bottom: 32, left: 100, right: 200 }, size, viewport);
    expect(p.up).toBe(false);
    expect(p.top).toBe(32 + 6);
  });

  it("clamps to the viewport with an 8 px margin on both sides", () => {
    const left = placeTooltip({ top: 300, bottom: 312, left: 0, right: 10 }, size, viewport);
    expect(left.left).toBe(8);
    const right = placeTooltip({ top: 300, bottom: 312, left: 390, right: 400 }, size, viewport);
    expect(right.left).toBe(400 - 120 - 8);
  });
});

describe("tooltip markup", () => {
  it("is a presentational fixed box, hidden until placed", () => {
    const html = renderToStaticMarkup(<TooltipBox placement={null}>12</TooltipBox>);
    expect(html).toContain('class="chart-tooltip"');
    expect(html).toContain('role="presentation"');
    expect(html).toContain("visibility:hidden");
    expect(
      renderToStaticMarkup(<TooltipBox placement={{ top: 5, left: 7 }}>12</TooltipBox>),
    ).toContain("top:5px;left:7px");
  });

  it("charts render no inline tooltip until a row is active", () => {
    const html = renderToStaticMarkup(
      <BarList
        ariaLabel="x"
        rows={[
          {
            key: "a",
            label: "a",
            segments: [{ key: "s", value: 1, series: "1" }],
            valueText: "1",
            tooltip: "tip",
          },
        ]}
      />,
    );
    expect(html).not.toContain("chart-tooltip");
    expect(html).toContain('aria-live="polite"');
  });
});
