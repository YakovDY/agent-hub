import { type PointerEvent, useRef } from "react";
import { ChartTooltip, pointAnchor } from "./ChartTooltip.tsx";
import { type LinePoint, linePath, lineScales, nearestIndex } from "./chart-math.ts";
import { useChartActive, useElementWidth } from "./use-chart.ts";

const HEIGHT = 32;
const MARGIN = { top: 4, right: 6, bottom: 4, left: 2 };

/**
 * A trend with no axes: one 2 px line, a dot on the last point, a tooltip per point on hover or
 * the arrow keys. `values` are evenly spaced; null leaves a hole. All-null renders nothing.
 */
export function Sparkline({
  values,
  tooltip,
  ariaLabel,
}: {
  values: Array<number | null>;
  tooltip: (index: number) => string;
  ariaLabel: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useElementWidth(ref, 120);
  const { active, setActive, onKeyDown, clear } = useChartActive(values.length);
  const known = values.filter((v): v is number => v !== null);
  if (known.length === 0) return null;
  const lo = Math.min(...known);
  const hi = Math.max(...known);
  const span = hi - lo || 1;
  // Scale to the data's own range so a flat-ish trend still shows its shape.
  const options = {
    width,
    height: HEIGHT,
    margin: MARGIN,
    t0: 0,
    t1: Math.max(1, values.length - 1),
    yMax: 1,
    gapMs: 1.5,
  };
  const { x, y } = lineScales(options);
  const norm = (v: number) => (hi === lo ? 0.5 : (v - lo) / span);
  const points: LinePoint[] = values.flatMap((v, i) => (v === null ? [] : [{ t: i, v: norm(v) }]));
  const xs = values.map((_, i) => x(i));
  const last = points[points.length - 1];
  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const index = nearestIndex(xs, ((event.clientX - box.left) / Math.max(1, box.width)) * width);
    if (index >= 0) setActive(index);
  };
  const activeValue = active === null ? null : values[active];
  return (
    <div className="chart sparkline" ref={ref}>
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
          <path className="chart-line series-1" d={linePath(points, options)} />
          {last && <circle className="chart-marker series-1" cx={x(last.t)} cy={y(last.v)} r={4} />}
          {active !== null && activeValue !== null && activeValue !== undefined && (
            <circle
              className="chart-marker series-1"
              cx={x(active)}
              cy={y(norm(activeValue))}
              r={4}
            />
          )}
        </svg>
        {active !== null && (
          <ChartTooltip anchor={() => pointAnchor(ref.current, xs[active], width)}>
            {tooltip(active)}
          </ChartTooltip>
        )}
      </div>
      <span className="visually-hidden" aria-live="polite">
        {active === null ? "" : tooltip(active)}
      </span>
    </div>
  );
}
