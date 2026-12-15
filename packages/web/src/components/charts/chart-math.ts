// FB-74: the pure layout of the metrics charts (scales, ticks, stacked shares, line paths), kept out
// of the components so it can be tested without a DOM.

/** Round away float noise (0.1 + 0.2) before it reaches a label or an attribute. */
export function tidy(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Axis ticks from 0 up to a round maximum that covers `max`, at most `maxTicks` of them (zero
 * included): 1, 2, 2.5 or 5 times a power of ten apart.
 */
export function niceTicks(max: number, maxTicks = 4): number[] {
  if (!Number.isFinite(max) || max <= 0) return [0, 1];
  const intervals = Math.max(1, maxTicks - 1);
  const power = 10 ** Math.floor(Math.log10(max / intervals));
  for (const factor of [1, 2, 2.5, 5, 10]) {
    const step = factor * power;
    if (Math.ceil(tidy(max / step)) <= intervals) {
      const count = Math.ceil(tidy(max / step));
      return Array.from({ length: count + 1 }, (_, i) => tidy(i * step));
    }
  }
  return [0, max];
}

export interface BarSpan {
  /** Where the segment starts and how wide it is, in percent of the full track. */
  start: number;
  width: number;
}

/**
 * The segments of each bar row as percentages of one shared scale (the largest row total, or `max`
 * when the scale is fixed, e.g. 100 for percentages). Negative values count as zero.
 */
export function barLayout(rows: number[][], max?: number): BarSpan[][] {
  const totals = rows.map((row) => row.reduce((sum, v) => sum + Math.max(0, v), 0));
  const scale = max ?? Math.max(1, ...totals);
  return rows.map((row) => {
    let start = 0;
    return row.map((value) => {
      const width = Math.min(100 - start, (Math.max(0, value) / scale) * 100);
      const span = { start: tidy(start), width: tidy(Math.max(0, width)) };
      start += width;
      return span;
    });
  });
}

/** The shares of one whole as spans of 0-100; an empty whole (total 0) gives zero widths. */
export function segmentLayout(values: number[]): BarSpan[] {
  const total = values.reduce((sum, v) => sum + Math.max(0, v), 0);
  if (total === 0) return values.map(() => ({ start: 0, width: 0 }));
  return (barLayout([values], total)[0] ?? []).map((span) => span);
}

export interface Margin {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface LinePoint {
  /** Epoch milliseconds. */
  t: number;
  v: number;
}

export interface LineLayoutOptions {
  width: number;
  height: number;
  margin: Margin;
  t0: number;
  t1: number;
  yMax: number;
  /** A hole longer than this between two points breaks the line. */
  gapMs: number;
}

/** Plot scales of a line or area chart on one shared time axis. */
export function lineScales(options: LineLayoutOptions) {
  const { width, height, margin, t0, t1, yMax } = options;
  const plotW = Math.max(1, width - margin.left - margin.right);
  const plotH = Math.max(1, height - margin.top - margin.bottom);
  const x = (t: number): number =>
    tidy(margin.left + ((Math.min(Math.max(t, t0), t1) - t0) / Math.max(1, t1 - t0)) * plotW);
  const y = (v: number): number =>
    tidy(margin.top + plotH - (Math.min(Math.max(v, 0), yMax) / Math.max(1e-9, yMax)) * plotH);
  return { x, y, plotW, plotH, baseline: margin.top + plotH };
}

/** The runs of consecutive points (no hole above `gapMs` inside a run). */
export function runsOf(points: LinePoint[], gapMs: number): LinePoint[][] {
  const runs: LinePoint[][] = [];
  for (const point of points) {
    const run = runs[runs.length - 1];
    const last = run?.[run.length - 1];
    if (run && last && point.t - last.t <= gapMs) run.push(point);
    else runs.push([point]);
  }
  return runs;
}

/** SVG path data of the line, one `M…L…` per run. */
export function linePath(points: LinePoint[], options: LineLayoutOptions): string {
  const { x, y } = lineScales(options);
  return runsOf(points, options.gapMs)
    .map((run) => run.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.t)} ${y(p.v)}`).join(""))
    .join("");
}

/** SVG path data of the area under the line down to the baseline, one closed shape per run. */
export function areaPath(points: LinePoint[], options: LineLayoutOptions): string {
  const { x, y, baseline } = lineScales(options);
  return runsOf(points, options.gapMs)
    .map((run) => {
      const first = run[0];
      const last = run[run.length - 1];
      if (!first || !last) return "";
      const top = run.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.t)} ${y(p.v)}`).join("");
      return `${top}L${x(last.t)} ${baseline}L${x(first.t)} ${baseline}Z`;
    })
    .join("");
}

/** The index of the point whose x is nearest to `px` (-1 for no points). */
export function nearestIndex(xs: number[], px: number): number {
  let best = -1;
  let distance = Number.POSITIVE_INFINITY;
  xs.forEach((x, i) => {
    const d = Math.abs(x - px);
    if (d < distance) {
      distance = d;
      best = i;
    }
  });
  return best;
}

/**
 * Vertical positions for end labels: each label wants its `ys[i]`, no two closer than `minGap`,
 * all inside [min, max]. The order of the input is kept.
 */
export function spreadLabels(ys: number[], minGap: number, min: number, max: number): number[] {
  const order = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y || a.i - b.i);
  const placed = order.map((entry) => Math.min(Math.max(entry.y, min), max));
  for (let i = 1; i < placed.length; i++) {
    const prev = placed[i - 1] as number;
    if ((placed[i] as number) < prev + minGap) placed[i] = prev + minGap;
  }
  // Pushing down may overflow the bottom: shift the stack back up.
  const overflow = (placed[placed.length - 1] ?? 0) - max;
  if (overflow > 0) {
    for (let i = placed.length - 1; i >= 0; i--) {
      const next = placed[i + 1];
      const limit = next === undefined ? max : next - minGap;
      placed[i] = Math.min(placed[i] as number, limit);
    }
  }
  const result = ys.map(() => 0);
  order.forEach((entry, k) => {
    result[entry.i] = tidy(placed[k] as number);
  });
  return result;
}

export interface SegmentRect {
  /** Index of the segment in the input. */
  index: number;
  x: number;
  width: number;
  /** The bar's data end: its right corners are rounded. */
  rounded: boolean;
}

/**
 * Pixel rectangles of the non-empty segments of a stacked bar: a `gap` of surface between
 * neighbours, the last one rounded at its data end, none narrower than 1 px.
 */
export function segmentRects(spans: BarSpan[], trackWidth: number, gap = 2): SegmentRect[] {
  const filled = spans.map((span, index) => ({ span, index })).filter((e) => e.span.width > 0);
  return filled.map((entry, k) => {
    const last = k === filled.length - 1;
    const x = (entry.span.start / 100) * trackWidth;
    const full = (entry.span.width / 100) * trackWidth;
    return {
      index: entry.index,
      x: tidy(x),
      width: tidy(Math.max(1, last ? full : full - gap)),
      rounded: last,
    };
  });
}

/** Path of a bar `height` tall: square at the baseline (left), `radius` at the data end if rounded. */
export function barPath(
  x: number,
  width: number,
  height: number,
  radius: number,
  rounded: boolean,
) {
  const r = rounded ? Math.min(radius, width, height / 2) : 0;
  const right = x + width;
  return [
    `M${tidy(x)} 0`,
    `H${tidy(right - r)}`,
    r > 0 ? `A${r} ${r} 0 0 1 ${tidy(right)} ${r}` : "",
    `V${tidy(height - r)}`,
    r > 0 ? `A${r} ${r} 0 0 1 ${tidy(right - r)} ${height}` : "",
    `H${tidy(x)}`,
    "Z",
  ].join("");
}

/**
 * The row or point a chart steps to on a key: arrows move by one, Home and End jump, Escape (or
 * any other key) leaves the state alone; `null` is "nothing active" (Escape clears it).
 */
export function stepIndex(current: number | null, key: string, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return current === null ? 0 : Math.min(count - 1, current + 1);
    case "ArrowLeft":
    case "ArrowUp":
      return current === null ? count - 1 : Math.max(0, current - 1);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "Escape":
      return null;
    default:
      return current;
  }
}

export interface ColumnRect {
  /** Index of the part in the input. */
  index: number;
  y: number;
  height: number;
  /** The topmost non-empty part: its top corners are rounded (the data end). */
  rounded: boolean;
}

/**
 * Vertical rectangles of one stacked column, first part at the baseline: a `gap` of surface
 * between neighbours, empty parts skipped, none shorter than 1 px.
 */
export function columnRects(values: number[], y: (value: number) => number, gap = 2): ColumnRect[] {
  const rects: ColumnRect[] = [];
  let sum = 0;
  values.forEach((value, index) => {
    if (value <= 0) return;
    const from = y(sum);
    sum += value;
    const to = y(sum);
    const first = rects.length === 0;
    rects.push({
      index,
      y: tidy(to),
      height: tidy(Math.max(1, from - to - (first ? 0 : gap))),
      rounded: false,
    });
  });
  const top = rects[rects.length - 1];
  if (top) top.rounded = true;
  return rects;
}

/** Path of a column part: square at the bottom, `radius` on the top corners if rounded. */
export function columnPath(
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  rounded: boolean,
): string {
  const r = rounded ? Math.min(radius, width / 2, height) : 0;
  const right = x + width;
  const bottom = y + height;
  return [
    `M${tidy(x)} ${tidy(bottom)}`,
    `V${tidy(y + r)}`,
    r > 0 ? `A${r} ${r} 0 0 1 ${tidy(x + r)} ${tidy(y)}` : "",
    `H${tidy(right - r)}`,
    r > 0 ? `A${r} ${r} 0 0 1 ${tidy(right)} ${tidy(y + r)}` : "",
    `V${tidy(bottom)}`,
    "Z",
  ].join("");
}
