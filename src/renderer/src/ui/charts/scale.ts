// Pure chart geometry: round axis ticks, compact value labels, band and linear scales, line and arc paths.
// No React here, so Usage, Dashboard and chat code can reuse the numbers without drawing anything.
import type { ChartSeries } from '../../../../shared/chartFormat';
import { CHART_SERIES } from '../../theme/tokens';

export type { ChartSeries };

/** The data every series chart takes (contract 9.3), plus optional `title`, `xLabel` (the label column's name) and hooks. */
export interface ChartData {
  labels: string[];
  series: ChartSeries[];
  unit?: string;
  height?: number;
  ariaLabel: string;
  title?: string;
  xLabel?: string;
  testId?: string;
  className?: string;
}

/** For an owner that writes the numbers in the user's language and draws the legend and the data table itself. */
export interface ChartTexts {
  /** A value in the tooltip and the table (`null`: a gap); `formatValue` and "-" when absent. */
  valueText?(value: number | null): string;
  /** A value on the axis; `formatValue` when absent. */
  tickText?(value: number): string;
  /** Leaves out the legend and the "Pokaż dane" switch under the plot. */
  bare?: boolean;
}

export const CHART_HEIGHT = 160;
const TICK_STEPS = [1, 2, 2.5, 5, 10];
/** Rough width of one character of the 11 px axis text, used to size the value gutter and thin the labels. */
const CHAR_W = 6.4;
/** The length of an axis text in characters; a percent sign takes the room of two. */
const axisChars = (text: string): number => text.length + (text.includes('%') ? 1 : 0);
/** The least distance of two axis values, in px. */
const TICK_GAP = 24;

const clean = (n: number): number => Number(n.toPrecision(12));

/** The smallest of 1, 2, 2.5, 5 x 10^n that is at least `raw`. */
function niceStep(raw: number): number {
  const base = 10 ** Math.floor(Math.log10(raw));
  for (const m of TICK_STEPS) if (m * base >= raw * (1 - 1e-9)) return clean(m * base);
  return clean(10 * base);
}

/**
 * Round ticks covering min..max in about `count` intervals (steps 1, 2, 2.5, 5 x 10^n). The range always reaches 0
 * (non-negative data starts at 0, non-positive data ends at 0); an empty range gives [0, 1].
 */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min > max) [min, max] = [max, min];
  if (min >= 0) min = 0;
  else if (max <= 0) max = 0;
  if (min === max) return [0, 1];
  const step = niceStep((max - min) / Math.max(1, Math.round(count)));
  const lo = Math.floor(min / step + 1e-9);
  const hi = Math.ceil(max / step - 1e-9);
  const ticks: number[] = [];
  for (let i = lo; i <= hi; i++) ticks.push(clean(i * step));
  return ticks;
}

const SCALES: readonly [number, string][] = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'k']];
const trimZeros = (text: string): string => (text.includes('.') ? text.replace(/\.?0+$/, '') : text);

/** A number as a short label: 1.2k, 3.4M; `$` prefix for unit USD, `%` suffix for unit %, other units after a space. */
export function formatValue(value: number, unit?: string): string {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  let text = '';
  for (let s = 0; s < SCALES.length && !text; s++) {
    const [div, suffix] = SCALES[s];
    if (abs < div) continue;
    const scaled = abs / div;
    const fixed = scaled.toFixed(scaled >= 100 ? 0 : 1);
    // 999.96k rounds to 1000k: step up to the next scale instead.
    if (Number(fixed) >= 1000 && s > 0) text = `${trimZeros((abs / SCALES[s - 1][0]).toFixed(1))}${SCALES[s - 1][1]}`;
    else text = `${trimZeros(fixed)}${suffix}`;
  }
  if (!text) {
    const fixed = abs.toFixed(abs >= 100 ? 0 : abs >= 10 ? 1 : 2);
    text = Number(fixed) >= 1000 ? '1k' : trimZeros(fixed);
  }
  const sign = value < 0 && text !== '0' ? '-' : '';
  if (unit === 'USD') return `${sign}$${text}`;
  if (unit === '%') return `${sign}${text}%`;
  return unit ? `${sign}${text} ${unit}` : `${sign}${text}`;
}

/** The colour of the i-th series: its own, else the chart palette in order. */
export function seriesColor(series: Pick<ChartSeries, 'color'>, index: number): string {
  return series.color ?? CHART_SERIES[index % CHART_SERIES.length];
}

/** The palette colour of the i-th slice or label. */
export const paletteColor = (index: number): string => CHART_SERIES[index % CHART_SERIES.length];

const num = (n: number): string => String(Math.round(n * 100) / 100);

/** An SVG path through the points; a null point lifts the pen, so the next point starts a new `M`. */
export function linePath(points: readonly ({ x: number; y: number } | null)[]): string {
  const parts: string[] = [];
  let down = false;
  for (const p of points) {
    if (!p) { down = false; continue; }
    parts.push(`${down ? 'L' : 'M'}${num(p.x)} ${num(p.y)}`);
    down = true;
  }
  return parts.join(' ');
}

/** Closed areas between each unbroken run of points and the baseline. */
export function areaPath(points: readonly ({ x: number; y: number } | null)[], baseline: number): string {
  const runs: { x: number; y: number }[][] = [];
  let run: { x: number; y: number }[] = [];
  for (const p of points) {
    if (p) run.push(p);
    else if (run.length) { runs.push(run); run = []; }
  }
  if (run.length) runs.push(run);
  return runs.map((r) => {
    const top = r.map((p) => `L${num(p.x)} ${num(p.y)}`).join(' ');
    return `M${num(r[0].x)} ${num(baseline)} ${top} L${num(r[r.length - 1].x)} ${num(baseline)} Z`;
  }).join(' ');
}

/** A ring slice between radii r0 < r1 from angle a0 to a1 (radians, clockwise from 12 o'clock). */
export function arcPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) {
    // A full ring: two halves, since an arc from a point to itself draws nothing.
    const mid = a0 + Math.PI;
    return `${arcPath(cx, cy, r0, r1, a0, mid)} ${arcPath(cx, cy, r0, r1, mid, a0 + Math.PI * 2)}`;
  }
  const pt = (r: number, a: number) => `${num(cx + Math.sin(a) * r)} ${num(cy - Math.cos(a) * r)}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${pt(r1, a0)} A${num(r1)} ${num(r1)} 0 ${large} 1 ${pt(r1, a1)} L${pt(r0, a1)} A${num(r0)} ${num(r0)} 0 ${large} 0 ${pt(r0, a0)} Z`;
}

/** Smallest and largest of the non-null values (0 and 0 when there are none). */
export function valueExtent(values: Iterable<number | null>): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return min === Infinity ? [0, 0] : [min, max];
}

export interface CartesianLayout {
  left: number;
  right: number;
  top: number;
  bottom: number;
  ticks: number[];
  band: number;
  /** Every n-th x label is drawn, so the labels do not overlap. */
  labelEvery: number;
  y(value: number): number;
  center(index: number): number;
  indexAt(x: number): number | null;
}

/** The plot box, value scale and label bands of a chart with a value axis on the left and labels below. */
export function cartesianLayout(o: { width: number; height: number; count: number; min: number; max: number; unit?: string; labels?: readonly string[]; tickText?(value: number): string }): CartesianLayout {
  const top = 8;
  const bottom = Math.max(top + 1, o.height - 22);
  // A low plot (a small dashboard card) has room for fewer values, or they would overlap.
  const ticks = niceTicks(o.min, o.max, Math.min(4, Math.max(1, Math.floor((bottom - top) / TICK_GAP))));
  const gutter = Math.max(...ticks.map((t) => axisChars(o.tickText ? o.tickText(t) : formatValue(t, o.unit)))) * CHAR_W + 10;
  const left = Math.round(gutter);
  const right = Math.max(left + 1, o.width - 6);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const count = Math.max(1, o.count);
  const band = (right - left) / count;
  const longest = Math.min(14, Math.max(1, ...(o.labels ?? []).map((l) => l.length)));
  const labelEvery = Math.max(1, Math.ceil((longest * CHAR_W + 8) / Math.max(1, band)));
  return {
    left, right, top, bottom, ticks, band, labelEvery,
    y: (value) => bottom - ((value - lo) / (hi - lo)) * (bottom - top),
    center: (index) => left + band * (index + 0.5),
    indexAt: (x) => (x < left - band / 2 || x > right + band / 2 ? null : Math.min(count - 1, Math.max(0, Math.floor((x - left) / band)))),
  };
}

/** A label cut to `max` characters with an ellipsis. */
export const shortLabel = (label: string, max = 14): string => (label.length > max ? `${label.slice(0, max - 1)}\u2026` : label);
