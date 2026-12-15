import { useRef } from "react";

import { t } from "../../i18n/uk.ts";
import { ChartTooltip } from "./ChartTooltip.tsx";
import { barLayout, barPath, segmentRects } from "./chart-math.ts";
import { useChartActive, useElementWidth } from "./use-chart.ts";

/** Which series colour a segment wears (`--series-1…3`, `--chart-neutral`). */
export type SeriesId = "1" | "2" | "3" | "neutral";

export interface BarSegmentData {
  key: string;
  value: number;
  series: SeriesId;
}

export interface BarRowData {
  key: string;
  label: string;
  segments: BarSegmentData[];
  /** The value at the bar's end, in `--text`. */
  valueText: string;
  /** Muted text after the value (a median, a count). */
  note?: string;
  /** Status in icon + word, never colour alone. */
  flag?: string;
  /** The exact numbers, shown on hover or focus and read as the row's text equivalent. */
  tooltip: string;
}

export interface LegendItem {
  series: SeriesId;
  label: string;
}

const BAR_HEIGHT = 12;
const RADIUS = 4;

/** Legend above a plot: a 10 px swatch and a muted name per series. */
export function ChartLegend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="chart-legend">
      {items.map((item) => (
        <li key={item.series}>
          <span className={`chart-swatch series-${item.series}`} aria-hidden="true" />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Horizontal bars, one per row: single, stacked (several segments) or ranked (the caller sorts).
 * One tab stop; the arrows step through the rows, the row's exact numbers show in a tooltip and
 * in a polite live region. `max` fixes the scale (100 for percentages); `track` draws the empty
 * rest of the bar (a meter).
 */
export function BarList({
  rows,
  ariaLabel,
  legend,
  max,
  track = false,
}: {
  rows: BarRowData[];
  ariaLabel: string;
  legend?: LegendItem[];
  max?: number;
  track?: boolean;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const rowEls = useRef<Array<HTMLDivElement | null>>([]);
  const width = useElementWidth(trackRef, 200);
  const { active, setActive, onKeyDown, clear } = useChartActive(rows.length);
  const layout = barLayout(
    rows.map((row) => row.segments.map((segment) => segment.value)),
    max,
  );
  const activeRow = active === null ? undefined : rows[active];
  return (
    <div className="chart bar-list">
      {legend && <ChartLegend items={legend} />}
      <div
        className="chart-rows"
        role="application"
        aria-label={ariaLabel}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is one tab stop
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={clear}
        onMouseLeave={clear}
      >
        {rows.map((row, i) => {
          const spans = layout[i] ?? [];
          const rects = segmentRects(spans, width);
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: hover is a pointer extra; the keyboard path is on the group
            <div
              key={row.key}
              ref={(el) => {
                rowEls.current[i] = el;
              }}
              className={`chart-row${active === i ? " is-active" : ""}`}
              onMouseEnter={() => setActive(i)}
              onPointerDown={() => setActive(i)}
            >
              <span className="chart-row-label">{row.label}</span>
              <div className="chart-row-bar" ref={i === 0 ? trackRef : undefined}>
                <svg
                  className="chart-svg"
                  width="100%"
                  height={BAR_HEIGHT}
                  viewBox={`0 0 ${width} ${BAR_HEIGHT}`}
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={row.tooltip}
                >
                  {track && (
                    <path className="chart-track" d={barPath(0, width, BAR_HEIGHT, RADIUS, true)} />
                  )}
                  {rects.map((rect) => {
                    const segment = row.segments[rect.index];
                    if (!segment) return null;
                    return (
                      <path
                        key={segment.key}
                        className={`chart-seg series-${segment.series}`}
                        d={barPath(rect.x, rect.width, BAR_HEIGHT, RADIUS, rect.rounded)}
                      />
                    );
                  })}
                </svg>
              </div>
              <span className="chart-row-value">
                {row.valueText}
                {row.note !== undefined && <span className="muted"> {row.note}</span>}
                {row.flag !== undefined && (
                  <span className="chart-flag">
                    {" "}
                    <span aria-hidden="true">⚠</span> {row.flag}
                  </span>
                )}
              </span>
              {active === i && (
                <ChartTooltip anchor={() => rowEls.current[i]?.getBoundingClientRect() ?? null}>
                  {row.tooltip}
                </ChartTooltip>
              )}
            </div>
          );
        })}
      </div>
      <span className="visually-hidden" aria-live="polite">
        {activeRow ? `${activeRow.label}: ${activeRow.tooltip}` : ""}
      </span>
      <span className="visually-hidden">{t("metrics.chartHint")}</span>
    </div>
  );
}
