import { type PointerEvent, useRef } from "react";
import type { SeriesId } from "./BarList.tsx";
import { ChartTooltip, pointAnchor } from "./ChartTooltip.tsx";
import {
  areaPath,
  type LinePoint,
  linePath,
  lineScales,
  nearestIndex,
  niceTicks,
  spreadLabels,
} from "./chart-math.ts";
import { useChartActive, useElementWidth } from "./use-chart.ts";

export interface LineSeries {
  key: string;
  /** Direct label at the line's right end. */
  name: string;
  series: SeriesId;
  /** One value per entry of `times`; null leaves a hole. */
  values: Array<number | null>;
}

export interface XTick {
  t: number;
  label: string;
}

const HEIGHT = 120;
const MARGIN = { top: 8, right: 64, bottom: 20, left: 36 };
const HOUR = 3_600_000;

/**
 * A line (or one area) chart over a time axis; several charts of one week share `t0`/`t1` so
 * their x scales line up (small multiples, never a second y axis). Hover or the arrow keys move
 * a crosshair over the nearest point and show `tooltip(index)`; markers appear only there.
 */
export function LineChart({
  times,
  lines,
  area = false,
  t0,
  t1,
  xTicks,
  formatTick,
  tooltip,
  ariaLabel,
  gapMs = HOUR * 1.5,
}: {
  times: number[];
  lines: LineSeries[];
  /** One series drawn as a 16 % area with its 2 px line. */
  area?: boolean;
  t0: number;
  t1: number;
  xTicks: XTick[];
  formatTick: (value: number) => string;
  tooltip: (index: number) => string;
  ariaLabel: string;
  /** A hole longer than this between two points breaks the line (default 1.5 h). */
  gapMs?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useElementWidth(ref, 360);
  const { active, setActive, onKeyDown, clear } = useChartActive(times.length);
  const yMaxData = Math.max(0, ...lines.flatMap((line) => line.values.map((v) => v ?? 0)));
  const ticks = niceTicks(yMaxData);
  const yMax = ticks[ticks.length - 1] ?? 1;
  const options = { width, height: HEIGHT, margin: MARGIN, t0, t1, yMax, gapMs };
  const { x, y, baseline } = lineScales(options);
  const pointsOf = (line: LineSeries): LinePoint[] =>
    times.flatMap((t, i) => {
      const v = line.values[i];
      return v === null || v === undefined ? [] : [{ t, v }];
    });
  const xs = times.map((t) => x(t));
  const lastY = lines.map((line) => {
    const pts = pointsOf(line);
    const last = pts[pts.length - 1];
    return last ? y(last.v) : baseline;
  });
  const labelY = spreadLabels(lastY, 13, MARGIN.top + 4, baseline - 2);

  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - box.left) / Math.max(1, box.width)) * width;
    const index = nearestIndex(xs, px);
    if (index >= 0) setActive(index);
  };
  const activeX = active === null ? null : xs[active];
  const text = active === null ? "" : tooltip(active);
  return (
    <div className="chart line-chart" ref={ref}>
      <div
        className="chart-rows"
        role="application"
        aria-label={ariaLabel}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is one tab stop
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={clear}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={(event) => event.pointerType !== "touch" && clear()}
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
                {formatTick(tick)}
              </text>
            </g>
          ))}
          {xTicks.map((tick) => (
            <text
              key={tick.t}
              className="chart-tick"
              x={x(tick.t)}
              y={HEIGHT - 4}
              textAnchor="start"
            >
              {tick.label}
            </text>
          ))}
          {area && lines[0] && (
            <path className="chart-area" d={areaPath(pointsOf(lines[0]), options)} />
          )}
          {lines.map((line) => (
            <path
              key={line.key}
              className={`chart-line series-${line.series}`}
              d={linePath(pointsOf(line), options)}
            />
          ))}
          {lines.map((line, i) => (
            <text
              key={line.key}
              className="chart-end-label"
              x={width - MARGIN.right + 6}
              y={(labelY[i] ?? baseline) + 4}
            >
              {line.name}
            </text>
          ))}
          {activeX !== null && activeX !== undefined && active !== null && (
            <g>
              <line
                className="chart-crosshair"
                x1={activeX}
                x2={activeX}
                y1={MARGIN.top}
                y2={baseline}
              />
              {lines.map((line) => {
                const v = line.values[active];
                const t = times[active];
                if (v === null || v === undefined || t === undefined) return null;
                return (
                  <circle
                    key={line.key}
                    className={`chart-marker series-${line.series}`}
                    cx={x(t)}
                    cy={y(v)}
                    r={4}
                  />
                );
              })}
            </g>
          )}
        </svg>
        {activeX !== null && activeX !== undefined && (
          <ChartTooltip anchor={() => pointAnchor(ref.current, activeX, width)}>
            {text}
          </ChartTooltip>
        )}
      </div>
      <span className="visually-hidden" aria-live="polite">
        {text}
      </span>
    </div>
  );
}
