import { ChartAxis } from './ChartAxis';
import { ChartFrame } from './ChartFrame';
import { CHART_HEIGHT, cartesianLayout, seriesColor, valueExtent, type ChartData } from './scale';

/** Grouped bars: one bar per series and label, a gap for a null value. */
export function Bars(p: ChartData) {
  const height = p.height ?? CHART_HEIGHT;
  const [min, max] = valueExtent(p.series.flatMap((s) => s.values));
  const layoutAt = (width: number) => cartesianLayout({ width, height, count: p.labels.length, min, max, unit: p.unit, labels: p.labels });
  const legend = p.series.map((s, i) => ({ id: s.id, label: s.label, color: seriesColor(s, i) }));
  return (
    <ChartFrame
      kind="bars"
      ariaLabel={p.ariaLabel}
      title={p.title}
      labels={p.labels}
      series={p.series}
      unit={p.unit}
      xLabel={p.xLabel}
      height={height}
      legend={legend}
      testId={p.testId}
      className={p.className}
      geometry={(width) => {
        const l = layoutAt(width);
        return { indexAt: (x) => l.indexAt(x), anchor: (i) => ({ x: l.center(i), y: l.top }) };
      }}
    >
      {({ width, active }) => {
        const l = layoutAt(width);
        const n = Math.max(1, p.series.length);
        const group = l.band * (n > 1 ? 0.78 : 0.62);
        const step = group / n;
        const gap = step > 4 ? 1 : 0;
        const zero = l.y(0);
        return (
          <>
            {active !== null ? <rect className="ui-chart-hover" x={l.center(active) - l.band / 2} y={l.top} width={l.band} height={l.bottom - l.top} /> : null}
            <ChartAxis layout={l} labels={p.labels} unit={p.unit} />
            {p.series.map((s, j) => (
              <g key={s.id} fill={seriesColor(s, j)}>
                {p.labels.map((_, i) => {
                  const v = s.values[i] ?? null;
                  if (v === null) return null;
                  const y = l.y(v);
                  return (
                    <rect
                      key={i}
                      className="ui-chart-bar"
                      x={l.center(i) - group / 2 + j * step + gap / 2}
                      y={Math.min(y, zero)}
                      width={Math.max(1, step - gap)}
                      height={Math.abs(zero - y)}
                    />
                  );
                })}
              </g>
            ))}
          </>
        );
      }}
    </ChartFrame>
  );
}
