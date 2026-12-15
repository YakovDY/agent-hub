import { useRef } from "react";
import { ChartLegend, type LegendItem, type SeriesId } from "./BarList.tsx";
import { ChartTooltip } from "./ChartTooltip.tsx";
import { columnPath, columnRects, niceTicks, tidy } from "./chart-math.ts";
import { useChartActive, useElementWidth } from "./use-chart.ts";

export interface ColumnPart {
  key: string;
  series: SeriesId;
  value: number;
}

export interface ColumnData {
  key: string;
  /** The axis label under the column. */
  label: string;
  parts: ColumnPart[];
  /** The exact numbers, shown on hover or focus. */
  tooltip: string;
}

const HEIGHT = 128;
const MARGIN = { top: 16, right: 8, bottom: 20, left: 28 };
const RADIUS = 4;
const MAX_COLUMN = 32;

/**
 * Stacked columns over a few categories (days): parts bottom-up in the order given, a 2 px surface
 * gap between them, the total printed on top. One tab stop; the arrows step through the columns.
 */
export function StackedColumns({
  columns,
  legend,
  ariaLabel,
}: {
  columns: ColumnData[];
  legend: LegendItem[];
  ariaLabel: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useElementWidth(ref, 320);
  const { active, setActive, onKeyDown, clear } = useChartActive(columns.length);
  const totals = columns.map((column) => column.parts.reduce((sum, part) => sum + part.value, 0));
  const ticks = niceTicks(Math.max(0, ...totals));
  const yMax = ticks[ticks.length - 1] ?? 1;
  const plotW = Math.max(1, width - MARGIN.left - MARGIN.right);
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const baseline = MARGIN.top + plotH;
  const y = (value: number) => tidy(baseline - (Math.min(Math.max(value, 0), yMax) / yMax) * plotH);
  const slot = plotW / Math.max(1, columns.length);
  const barW = Math.min(MAX_COLUMN, Math.max(4, slot * 0.6));
  const activeColumn = active === null ? undefined : columns[active];
  return (
    <div className="chart stacked-columns" ref={ref}>
      <ChartLegend items={legend} />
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
        <svg
          className="chart-svg"
          width="100%"
          height={HEIGHT}
          viewBox={`0 0 ${width} ${HEIGHT}`}
          role="img"
          aria-label={ariaLabel}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                className={tick === 0 ? "chart-axis" : "chart-grid"}
                x1={MARGIN.left}
                x2={width - MARGIN.right}
                y1={y(tick)}
                y2={y(tick)}
              />
              <text className="chart-tick" x={MARGIN.left - 6} y={y(tick) + 4} textAnchor="end">
                {tick}
              </text>
            </g>
          ))}
          {columns.map((column, i) => {
            const cx = MARGIN.left + slot * i + slot / 2;
            const x = cx - barW / 2;
            const rects = columnRects(
              column.parts.map((part) => part.value),
              y,
            );
            const total = totals[i] ?? 0;
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: hover is a pointer extra; the keyboard path is on the group
              <g
                key={column.key}
                data-col={i}
                className={active === i ? "chart-col is-active" : "chart-col"}
                onMouseEnter={() => setActive(i)}
                onPointerDown={() => setActive(i)}
              >
                <rect
                  className="chart-hit"
                  x={cx - slot / 2}
                  y={MARGIN.top}
                  width={slot}
                  height={plotH}
                />
                {rects.map((rect) => {
                  const part = column.parts[rect.index];
                  if (!part) return null;
                  return (
                    <path
                      key={part.key}
                      className={`chart-col-part series-${part.series}`}
                      d={columnPath(x, rect.y, barW, rect.height, RADIUS, rect.rounded)}
                    />
                  );
                })}
                {total > 0 && (
                  <text className="chart-col-total" x={cx} y={y(total) - 4} textAnchor="middle">
                    {total}
                  </text>
                )}
                <text className="chart-tick" x={cx} y={HEIGHT - 4} textAnchor="middle">
                  {column.label}
                </text>
              </g>
            );
          })}
        </svg>
        {activeColumn && (
          <ChartTooltip
            anchor={() =>
              ref.current?.querySelector(`[data-col="${active}"]`)?.getBoundingClientRect() ?? null
            }
          >
            {activeColumn.tooltip}
          </ChartTooltip>
        )}
      </div>
      <span className="visually-hidden" aria-live="polite">
        {activeColumn ? activeColumn.tooltip : ""}
      </span>
    </div>
  );
}
