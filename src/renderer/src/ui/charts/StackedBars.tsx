import type { ReactElement } from 'react';
import { ChartAxis } from './ChartAxis';
import { ChartFrame } from './ChartFrame';
import { CHART_HEIGHT, cartesianLayout, formatValue, seriesColor, type ChartData, type ChartTexts } from './scale';

/**
 * One bar per label with the series stacked on it (positive values up from 0, negative ones down). `stack: 'percent'`
 * scales every bar to the share of its total; the tooltip and the table keep the real values.
 */
export function StackedBars(p: ChartData & ChartTexts & { stack?: 'normal' | 'percent' }) {
  const height = p.height ?? CHART_HEIGHT;
  const percent = p.stack === 'percent';
  const totals = p.labels.map((_, i) => p.series.reduce((sum, s) => sum + Math.abs(s.values[i] ?? 0), 0));
  const shown = (v: number, i: number) => (percent ? (totals[i] > 0 ? (v / totals[i]) * 100 : 0) : v);
  let min = 0;
  let max = 0;
  p.labels.forEach((_, i) => {
    let up = 0;
    let down = 0;
    for (const s of p.series) {
      const v = s.values[i] ?? null;
      if (v === null) continue;
      if (v >= 0) up += shown(v, i); else down += shown(v, i);
    }
    max = Math.max(max, up);
    min = Math.min(min, down);
  });
  const axisUnit = percent ? '%' : p.unit;
  // An owner's axis texts are for its unit, not for the percents of a scaled chart.
  const tickText = percent ? undefined : p.tickText;
  const layoutAt = (width: number) => cartesianLayout({ width, height, count: p.labels.length, min, max, unit: axisUnit, labels: p.labels, tickText });
  const legend = p.series.map((s, i) => ({ id: s.id, label: s.label, color: seriesColor(s, i) }));
  return (
    <ChartFrame
      kind="stacked"
      ariaLabel={p.ariaLabel}
      title={p.title}
      labels={p.labels}
      series={p.series}
      unit={p.unit}
      xLabel={p.xLabel}
      height={height}
      legend={legend}
      bare={p.bare}
      valueText={p.valueText}
      testId={p.testId}
      className={p.className}
      geometry={(width) => {
        const l = layoutAt(width);
        return { indexAt: (x) => l.indexAt(x), anchor: (i) => ({ x: l.center(i), y: l.top }) };
      }}
      tooltipRows={(i) => p.series.map((s, j) => {
        const v = s.values[i] ?? null;
        const share = percent && v !== null ? ` (${formatValue(shown(v, i), '%')})` : '';
        return { id: s.id, label: s.label, color: seriesColor(s, j), value: `${p.valueText?.(v) ?? (v === null ? '-' : formatValue(v, p.unit))}${share}` };
      })}
    >
      {({ width, active }) => {
        const l = layoutAt(width);
        const barW = Math.max(1, l.band * 0.62);
        const bars: ReactElement[] = [];
        p.labels.forEach((_, i) => {
          let up = 0;
          let down = 0;
          p.series.forEach((s, j) => {
            const v = s.values[i] ?? null;
            // A zero has no height: its outline would only cut the axis line.
            if (v === null || v === 0) return;
            const size = shown(v, i);
            const from = size >= 0 ? up : down;
            const to = from + size;
            if (size >= 0) up = to; else down = to;
            const y0 = l.y(from);
            const y1 = l.y(to);
            bars.push(
              <rect
                key={`${i}:${s.id}`}
                className="ui-chart-bar"
                fill={seriesColor(s, j)}
                x={l.center(i) - barW / 2}
                y={Math.min(y0, y1)}
                width={barW}
                height={Math.abs(y1 - y0)}
              />,
            );
          });
        });
        return (
          <>
            {active !== null ? <rect className="ui-chart-hover" x={l.center(active) - l.band / 2} y={l.top} width={l.band} height={l.bottom - l.top} /> : null}
            <ChartAxis layout={l} labels={p.labels} unit={axisUnit} tickText={tickText} />
            {bars}
          </>
        );
      }}
    </ChartFrame>
  );
}
