import { useRef } from "react";
import type { LegendItem, SeriesId } from "./BarList.tsx";
import { ChartTooltip } from "./ChartTooltip.tsx";
import { barPath, segmentLayout, segmentRects } from "./chart-math.ts";
import { useChartActive, useElementWidth } from "./use-chart.ts";

export interface SegmentData {
  key: string;
  label: string;
  value: number;
  series: SeriesId;
}

/**
 * One whole split into parts: a thin (12 px) or tall (24 px) bar. The legend below carries each
 * part's name and count (the value sits beside the colour, never colour alone); segments step
 * with the arrow keys and show a tooltip.
 */
export function SegmentedBar({
  segments,
  ariaLabel,
  tall = false,
}: {
  segments: SegmentData[];
  ariaLabel: string;
  tall?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useElementWidth(ref, 240);
  const height = tall ? 24 : 12;
  const { active, setActive, onKeyDown, clear } = useChartActive(segments.length);
  const spans = segmentLayout(segments.map((segment) => segment.value));
  const rects = segmentRects(spans, width);
  const activeSegment = active === null ? undefined : segments[active];
  const legend: Array<LegendItem & { value: number; label: string }> = segments.map((s) => ({
    series: s.series,
    label: s.label,
    value: s.value,
  }));
  return (
    <div className="chart segmented">
      <div
        ref={ref}
        className="chart-rows"
        role="application"
        aria-label={ariaLabel}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is one tab stop
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={clear}
        onMouseLeave={clear}
      >
        <svg
          className="chart-svg"
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={ariaLabel}
        >
          {rects.map((rect) => {
            const segment = segments[rect.index];
            if (!segment) return null;
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: pointer hover extra
              <path
                key={segment.key}
                data-seg={rect.index}
                className={`chart-seg series-${segment.series}${active === rect.index ? " is-active" : ""}`}
                d={barPath(rect.x, rect.width, height, 4, rect.rounded)}
                onMouseEnter={() => setActive(rect.index)}
                onPointerDown={() => setActive(rect.index)}
              />
            );
          })}
        </svg>
        {activeSegment && (
          <ChartTooltip
            anchor={() =>
              ref.current?.querySelector(`[data-seg="${active}"]`)?.getBoundingClientRect() ?? null
            }
          >
            {activeSegment.label}: {activeSegment.value}
          </ChartTooltip>
        )}
      </div>
      <ul className="chart-legend">
        {legend.map((item, i) => (
          <li key={segments[i]?.key} className={active === i ? "is-active" : undefined}>
            <span className={`chart-swatch series-${item.series}`} aria-hidden="true" />
            {item.label} <span className="chart-legend-value">{item.value}</span>
          </li>
        ))}
      </ul>
      <span className="visually-hidden" aria-live="polite">
        {activeSegment ? `${activeSegment.label}: ${activeSegment.value}` : ""}
      </span>
    </div>
  );
}
