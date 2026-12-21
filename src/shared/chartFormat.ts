// The chart text format (docs/dashboard-charts.md): optional `key: value` settings, then CSV. Shared by the chart
// components, Markdown chat blocks and dashboard cards. Error texts stay English: agents read them through MCP.
import { detectDelimiter, parseDelimited } from './csv';

export const CHART_SOURCE_MAX = 20000;
export const CHART_ROWS_MAX = 500;
export const CHART_SERIES_MAX = 8;

export const CHART_TYPES = ['bar', 'line', 'area', 'donut', 'stackedBar'] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export const CHART_STACKS = ['normal', 'percent'] as const;

export interface ChartSpec {
  type: ChartType;
  title?: string;
  unit?: string;
  x?: string;
  stack?: string;
  columns: string[];
  rows: string[][];
}

export interface ChartSeries { id: string; label: string; color?: string; values: (number | null)[] }

export type ChartParse = { ok: true; spec: ChartSpec } | { ok: false; error: string };

const SETTING = /^([A-Za-z][A-Za-z0-9]*):(?:\s+(.*))?$/;
const FENCE_OPEN = /^```\s*chart$/;
const FENCE_CLOSE = /^```$/;

const refuse = (error: string): ChartParse => ({ ok: false, error });

/** Drops the ```chart opening line and the ``` closing line when they are there. */
function stripFence(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === '') start++;
  while (end > start && lines[end - 1].trim() === '') end--;
  if (start < end && FENCE_OPEN.test(lines[start].trim())) {
    start++;
    if (end > start && FENCE_CLOSE.test(lines[end - 1].trim())) end--;
  }
  return lines.slice(start, end);
}

export function parseChart(text: string): ChartParse {
  if (text.length > CHART_SOURCE_MAX) return refuse(`chart source over ${CHART_SOURCE_MAX} characters`);
  const lines = stripFence(text.split(/\r\n|\r|\n/));

  const settings = new Map<string, string>();
  let header = 0;
  for (; header < lines.length; header++) {
    const line = lines[header].trim();
    if (line === '') continue;
    const m = SETTING.exec(line);
    if (!m) break;
    settings.set(m[1], (m[2] ?? '').trim());
  }
  const setting = (key: string): string | undefined => settings.get(key) || undefined;

  const type = setting('type') ?? 'bar';
  if (!(CHART_TYPES as readonly string[]).includes(type)) return refuse(`unknown chart type "${type}"`);

  const csv = lines.slice(header).join('\n');
  const parsed = parseDelimited(csv, detectDelimiter(csv), CHART_SOURCE_MAX + 1).rows
    .map((row) => row.map((cell) => cell.trim()))
    .filter((row) => row.some((cell) => cell !== ''));
  const columns = parsed[0] ?? [];
  if (columns.length < 2) return refuse('a chart needs at least two columns');
  const rows = parsed.slice(1).map((row) => columns.map((_, i) => row[i] ?? ''));
  if (rows.length === 0) return refuse('a chart needs at least one data row');

  const x = setting('x');
  if (x !== undefined && !columns.includes(x)) return refuse(`x column "${x}" not found`);
  const stack = setting('stack');
  if (stack !== undefined && !(CHART_STACKS as readonly string[]).includes(stack)) return refuse('stack must be normal or percent');
  if (columns.length - 1 > CHART_SERIES_MAX) return refuse(`at most ${CHART_SERIES_MAX} series`);
  if (rows.length > CHART_ROWS_MAX) return refuse(`at most ${CHART_ROWS_MAX} rows`);

  const spec: ChartSpec = { type: type as ChartType, columns, rows };
  const title = setting('title');
  const unit = setting('unit');
  if (title !== undefined) spec.title = title;
  if (unit !== undefined) spec.unit = unit;
  if (x !== undefined) spec.x = x;
  if (stack !== undefined) spec.stack = stack;
  return { ok: true, spec };
}

/** A cell as a number: spaces and `_` are digit separators; an empty or non-numeric cell is null (a gap). */
export function chartValue(cell: string | undefined): number | null {
  const clean = (cell ?? '').replace(/[\s_]/g, '');
  if (clean === '') return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

/** Labels from the x column, one series per other column (a donut takes the first numeric column only). */
export function chartData(spec: ChartSpec): { labels: string[]; series: ChartSeries[]; unit?: string } {
  const xIndex = Math.max(0, spec.x === undefined ? 0 : spec.columns.indexOf(spec.x));
  const rows = spec.rows.slice(0, CHART_ROWS_MAX);
  const labels = rows.map((row) => row[xIndex] ?? '');
  const used = new Set<string>();
  let series: ChartSeries[] = [];
  spec.columns.forEach((name, i) => {
    if (i === xIndex) return;
    let id = name || `column${i + 1}`;
    for (let n = 2; used.has(id); n++) id = `${name || `column${i + 1}`}-${n}`;
    used.add(id);
    series.push({ id, label: name, values: rows.map((row) => chartValue(row[i])) });
  });
  if (spec.type === 'donut') {
    const numeric = series.find((s) => s.values.some((v) => v !== null));
    series = numeric ? [numeric] : series.slice(0, 1);
  }
  const data: { labels: string[]; series: ChartSeries[]; unit?: string } = { labels, series: series.slice(0, CHART_SERIES_MAX) };
  if (spec.unit !== undefined) data.unit = spec.unit;
  return data;
}
